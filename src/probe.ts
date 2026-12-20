import {setTimeout as delay} from 'node:timers/promises'
import type {GlyphRead} from './caret-page.ts'
import {
  androidFrame,
  iosFrame,
  glyphPoint,
  readGlyphExpression,
} from './caret.ts'
import {writeArtifact} from './device/util.ts'
import {parseXml, nodeBounds, type XmlNode} from './gboard/hierarchy.ts'

export type ProbeSpec =
  | {kind: 'doubleTap' | 'tripleTap'; at: number; timing?: boolean}
  | {kind: 'holdDrag'; from: number; to: number; holdMs: number}
  | {kind: 'doubleTapHoldDrag'; from: number; to: number}
  | {kind: 'dragPoint'; fromXY: 'selectionStart' | 'selectionEnd'; to: number}
  | {kind: 'tapPage'; selector: string}
  | {kind: 'tapNative'; label: 'Copy' | 'More'}

type Point = [number, number]
export function touchActions(
  from: Point,
  to: Point,
  holdMs: number,
  double = false,
) {
  const down = {type: 'pointerDown', button: 0} as const
  const up = {type: 'pointerUp', button: 0} as const
  const move = (point: Point, duration: number) => ({
    type: 'pointerMove' as const,
    origin: 'viewport' as const,
    x: point[0],
    y: point[1],
    duration,
  })
  return [
    move(from, 0),
    ...(double ? [down, up] : []),
    down,
    {type: 'pause' as const, duration: holdMs},
    move(to, 350),
    up,
  ]
}
type Backend = {
  ios: boolean
  base: string
  read: (expression: string) => Promise<unknown>
  source: () => Promise<string>
  screenshot: (base: string) => Promise<void>
  markSent: (label: string) => void
  send: (from: Point, to: Point | undefined) => Promise<void>
}

type Snapshot = {
  selection: {anchor: number | null; focus: number | null} | null
  selectedText: string | null
  activeElement: string
  events?: {type: string; target: string}[]
}

function inventory(xml: string, ios: boolean) {
  const parents: XmlNode[] = []
  const nodes = []
  for (const node of parseXml(xml)) {
    parents.length = node.depth
    const {tag, attrs} = node
    const menu = [node, ...parents].some((parent) =>
      ios
        ? /XCUIElementTypeMenu(Item)?$/.test(parent.tag)
        : parent.attrs['resource-id']?.startsWith(
            'android:id/floating_toolbar',
          ),
    )
    const outside = !parents.some((parent) =>
      /XCUIElementType(WebView|Keyboard)$/.test(parent.tag),
    )
    parents.push(node)
    if (
      !menu &&
      !(ios
        ? outside && /XCUIElementType(Button|Other)$/.test(tag)
        : /handle|selection/i.test(`${attrs.class} ${attrs['resource-id']}`))
    )
      continue
    const labels = [attrs.label, attrs.name, attrs.text, attrs['content-desc']]
    const more =
      ios &&
      labels.some(
        (label) =>
          label &&
          /^(More|More…|Show More Items|More Items|Forward|›|chevron.right)$/i.test(
            label,
          ),
      )
    const rect = ios
      ? {
          x: Number(attrs.x),
          y: Number(attrs.y),
          width: Number(attrs.width),
          height: Number(attrs.height),
        }
      : undefined
    nodes.push({tag, attrs, depth: node.depth, menu, more, rect})
  }
  const present = nodes.some(
    (node) =>
      node.menu ||
      (ios &&
        [node.attrs.name, node.attrs.label].some(
          (label) =>
            label === 'Copy' || label === 'Select All' || label === 'Cut',
        )),
  )
  return {present, nodes}
}

function bounds(
  node: ReturnType<typeof inventory>['nodes'][number],
): [number, number, number, number] {
  const {rect} = node
  return rect
    ? [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]
    : nodeBounds(node)
}

function menuPoint(list: ReturnType<typeof inventory>, label: string): Point {
  const candidates = list.nodes.filter((node) => {
    const {attrs} = node
    if (attrs.visible === 'false' || attrs.enabled === 'false') return false
    if (label === 'More')
      return (
        node.more &&
        (node.menu ||
          list.nodes.some((item) => {
            if (
              !item.rect ||
              !node.rect ||
              ![item.attrs.name, item.attrs.label].includes('Copy')
            )
              return false
            return (
              Math.abs(
                item.rect.y +
                  item.rect.height / 2 -
                  node.rect.y -
                  node.rect.height / 2,
              ) < 12
            )
          }))
      )
    return (
      label === 'Copy' &&
      [attrs.label, attrs.name, attrs.text, attrs['content-desc']].includes(
        label,
      )
    )
  })
  const match = candidates.find((node) => node.menu) ?? candidates[0]
  if (!match) throw new Error(`no menu item ${label}`)
  const [left, top, right, bottom] = bounds(match)
  if (!(right > left && bottom > top)) throw new Error('no menu bounds')
  return [Math.floor((left + right) / 2), Math.floor((top + bottom) / 2)]
}

export async function probeGesture(spec: ProbeSpec, backend: Backend) {
  const {base, ios} = backend
  const errors: string[] = []
  const report: Record<string, unknown> = {spec, base, sent: false, errors}
  async function source(name: string) {
    const xml = await backend.source()
    writeArtifact(`${base}-${name}.xml`, xml)
    return xml
  }
  const targets =
    'at' in spec
      ? [spec.at]
      : 'to' in spec
        ? [spec.kind === 'dragPoint' ? spec.fromXY : spec.from, spec.to]
        : spec.kind === 'tapPage'
          ? [spec.selector]
          : []
  const geometry = async () =>
    (await backend.read(
      `[${targets.map(readGlyphExpression).join(',')}]`,
    )) as GlyphRead[]
  const snapshot = async (method: string) =>
    (await backend.read(`window.selectionProbe.${method}()`)) as Snapshot
  let before: Snapshot | undefined
  let prior: ReturnType<typeof inventory> | undefined
  try {
    const first = await geometry()
    const xml = await source('before')
    prior = inventory(xml, ios)
    report.menuBefore = prior
    const second = await geometry()
    const stable = (reads: GlyphRead[]) =>
      JSON.stringify(
        reads.map((read) => ({
          ...read,
          touches: undefined,
          selection: undefined,
        })),
      )
    report.geometry = second
    if (stable(first) !== stable(second))
      throw new Error('target moved across source read')
    const points = second.map((read, index) => {
      if (!read || 'refused' in read)
        throw new Error(read?.refused ?? 'not connected')
      const mapped = glyphPoint(
        Number(targets[index]),
        read,
        ios ? iosFrame(xml) : androidFrame(xml),
        ios ? 1 : read.devicePixelRatio,
      )
      if ('refused' in mapped) throw new Error(mapped.refused)
      return mapped.point
    })
    if (spec.kind === 'tapNative') points.push(menuPoint(prior, spec.label))
    report.points = points
    const [screenX, screenY] = points[0]!
    for (const item of prior.nodes) {
      const {attrs} = item
      if (
        ![attrs.name, attrs.label, attrs.text, attrs['content-desc']].some(
          (label) => label && /^(cut|paste|delete|replace)/i.test(label),
        )
      )
        continue
      const [left, top, right, bottom] = bounds(item)
      if (
        screenX >= left &&
        screenX <= right &&
        screenY >= top &&
        screenY <= bottom
      )
        throw new Error('editing menu item covers start point')
    }
    before = await snapshot('begin')
    report.before = before
    backend.markSent(spec.kind)
    report.sent = true
    const started = Date.now()
    try {
      await backend.send(points[0]!, points[1])
    } finally {
      report.gestureMs = Date.now() - started
    }
  } catch (error) {
    if (report.sent) errors.push(String(error))
    else report.refused = String(error)
    if (!before)
      try {
        report.before = before = await snapshot('begin')
      } catch (error) {
        errors.push(String(error))
      }
  }
  const start = Date.now()
  const elapsed = () => Date.now() - start
  const timing = 'timing' in spec && spec.timing
  const schedule = timing ? [300, 800, 1500, 3000] : [300, 1500]
  const captures: Record<string, unknown>[] = []
  report.captures = captures
  const reads: unknown[] = []
  let nextRead = 0
  let settled = false
  let lastMenu: ReturnType<typeof inventory> | undefined
  while (schedule.length || (!settled && elapsed() < 5000)) {
    const due = schedule[0] ?? Infinity
    if (elapsed() >= due) {
      schedule.shift()
      const capture: Record<string, unknown> = {due}
      captures.push(capture)
      if (due === 300 || due === 1500) {
        capture.screenshotMs = elapsed()
        try {
          await backend.screenshot(`${base}-${due}`)
        } catch (error) {
          errors.push(String(error))
        }
      }
      if (timing || due === 1500) {
        capture.sourceMs = elapsed()
        try {
          const xml = await source(schedule.length ? String(due) : 'after')
          capture.returnedMs = elapsed()
          lastMenu = inventory(xml, ios)
          capture.menuPresent = lastMenu.present
          capture.items = lastMenu.nodes.filter(
            (node) =>
              node.menu ||
              node.more ||
              (ios &&
                [node.attrs.name, node.attrs.label].some(
                  (label) =>
                    label && /^(Copy|Cut|Paste|Select All)$/.test(label),
                )),
          )
        } catch (error) {
          errors.push(String(error))
        }
      }
      continue
    }
    if (!settled && elapsed() >= nextRead && elapsed() < 5000) {
      try {
        const {selection} = await snapshot('read')
        settled =
          reads.length > 0 &&
          JSON.stringify(reads.at(-1)) === JSON.stringify(selection) &&
          elapsed() <= 5000
        reads.push(selection)
      } catch (error) {
        errors.push(String(error))
        nextRead = Infinity
        continue
      }
      report.settle = {settled, ms: elapsed(), reads}
      nextRead = elapsed() + 100
      continue
    }
    await delay(
      Math.max(
        0,
        Math.min(due, settled ? Infinity : Math.min(nextRead, 5000)) -
          elapsed(),
      ),
    )
  }
  if (!settled) report.settle = {settled, ms: Math.min(5000, elapsed()), reads}
  report.menuAfter = lastMenu
  report.menuClosed =
    prior && lastMenu ? prior.present && !lastMenu.present : null
  try {
    const after = await snapshot('end')
    report.after = after
    report.focusLeft =
      after.events?.some(
        (event) => event.type === 'blur' && event.target === 'ed',
      ) ||
      (before?.activeElement === 'ed' && after.activeElement !== 'ed')
    const span = (state: Snapshot | undefined) =>
      Math.abs((state?.selection?.anchor ?? 0) - (state?.selection?.focus ?? 0))
    if (spec.kind === 'dragPoint') report.extended = span(after) > span(before)
  } catch (error) {
    errors.push(String(error))
  }
  try {
    writeArtifact(`${base}.json`, JSON.stringify(report))
  } catch (error) {
    errors.push(String(error))
  }
  return report
}
