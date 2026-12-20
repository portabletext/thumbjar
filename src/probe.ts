import {setTimeout as delay} from 'node:timers/promises'
import type {GlyphRead} from './caret-page.ts'
import {
  androidFrame,
  iosFrame,
  glyphPoint,
  screenPoint,
  readGlyphExpression,
} from './caret.ts'
import {writeArtifact} from './device/util.ts'
import {parseXml, nodeBounds, type XmlNode} from './gboard/hierarchy.ts'

export type ProbeSpec =
  | {kind: 'doubleTap'; at: number; immediate?: boolean}
  | {kind: 'tap'; at: number}
  | {kind: 'tapPage'; selector: string; waitMs?: number}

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
  send: (point: Point) => Promise<void>
}

type Snapshot = {
  selection: {anchor: number | null; focus: number | null} | null
  selectedText: string | null
  activeElement: string
  events?: {type: string; target: string; onTarget: boolean}[]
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

type Rect = [number, number, number, number]
function iosBounds({attrs}: XmlNode): Rect {
  const left = Number(attrs.x)
  const top = Number(attrs.y)
  return [left, top, left + Number(attrs.width), top + Number(attrs.height)]
}

function containers(xml: string, ios: boolean) {
  const menu: Rect[] = []
  const keyboard: Rect[] = []
  const parents: XmlNode[] = []
  let common: XmlNode[] | undefined
  for (const node of parseXml(xml)) {
    const {attrs, tag} = node
    if (ios) {
      parents.length = node.depth
      if (attrs.visible === 'true') {
        if (tag === 'XCUIElementTypeKeyboard') keyboard.push(iosBounds(node))
        if (tag === 'XCUIElementTypeMenuItem')
          common = common
            ? common.filter((ancestor, index) => parents[index] === ancestor)
            : [...parents]
      }
      parents.push(node)
    } else if (
      attrs.package === 'com.android.chrome' &&
      attrs['resource-id'] === 'android:id/floating_popup_container'
    ) {
      menu.push(nodeBounds(node))
    } else if (
      attrs.package === 'com.google.android.inputmethod.latin' &&
      attrs.bounds
    ) {
      const rect = nodeBounds(node)
      if (rect[2] <= rect[0] || rect[3] <= rect[1]) continue
      const box = keyboard[0]
      keyboard[0] = box
        ? [
            Math.min(box[0], rect[0]),
            Math.min(box[1], rect[1]),
            Math.max(box[2], rect[2]),
            Math.max(box[3], rect[3]),
          ]
        : rect
    }
  }
  const ancestor = common?.at(-1)
  if (ancestor) menu.push(iosBounds(ancestor))
  return {
    menu,
    keyboard,
    menuNode:
      ancestor?.tag ??
      (menu.length ? 'android:id/floating_popup_container' : null),
  }
}

function coverage(
  xml: string,
  ios: boolean,
  read: GlyphRead | null,
  sourceMs: number,
) {
  const boxes = containers(xml, ios)
  const mapped =
    !read || 'refused' in read
      ? {refused: read?.refused ?? 'not connected'}
      : screenPoint(
          read.glyph,
          read,
          ios ? iosFrame(xml) : androidFrame(xml),
          ios ? 1 : read.devicePixelRatio,
        )
  if ('refused' in mapped)
    return {
      covered: null,
      by: null,
      rect: null,
      point: null,
      sourceMs,
      boxes,
      labelCovered: null,
      refused: mapped.refused,
    }
  const {point} = mapped
  const contains = ([left, top, right, bottom]: Rect) =>
    point[0] >= left &&
    point[0] <= right &&
    point[1] >= top &&
    point[1] <= bottom
  const menu = boxes.menu.find(contains)
  const keyboard = boxes.keyboard.find(contains)
  const by = menu ? 'menu' : keyboard ? 'keyboard' : null
  const labelCovered = inventory(xml, ios).nodes.some((item) => {
    const {attrs} = item
    return (
      [attrs.name, attrs.label, attrs.text, attrs['content-desc']].some(
        (label) => label && /^(cut|paste|delete|replace)/i.test(label),
      ) && contains(bounds(item))
    )
  })
  return {
    covered: by !== null,
    by,
    rect: menu ?? keyboard ?? null,
    point,
    sourceMs,
    boxes,
    labelCovered,
  }
}

export async function probeGesture(spec: ProbeSpec, backend: Backend) {
  const {base, ios} = backend
  const errors: string[] = []
  const report: Record<string, unknown> = {spec, base, sent: false, errors}
  const page = spec.kind === 'tapPage'
  const immediate = spec.kind === 'doubleTap' && spec.immediate
  const target = page ? spec.selector : spec.at
  const geometry = async () =>
    (await backend.read(readGlyphExpression(target))) as GlyphRead | null
  const snapshot = async (method: string, selector?: string) =>
    (await backend.read(
      `window.selectionProbe.${method}(${JSON.stringify(selector)})`,
    )) as Snapshot
  let before: Snapshot | undefined
  const sources: {xml: string; started: number; sourceMs: number}[] = []
  try {
    if (page && spec.waitMs) await delay(spec.waitMs)
    const first = await geometry()
    if (page) report.count = first?.count
    for (let index = 0; index < (page ? 2 : 1); index++) {
      const started = Date.now()
      const xml = await backend.source()
      sources.push({xml, started, sourceMs: Date.now() - started})
    }
    const second = await geometry()
    report.geometry = [first, second]
    const reads = sources.map(({xml, sourceMs}, index) =>
      coverage(xml, ios, index ? second : first, sourceMs),
    )
    report.coverage = reads
    if (page) {
      const delta = sources[1]!.started - sources[0]!.started
      report.betweenMs = delta
      report.gapMs = delta - sources[0]!.sourceMs
    }
    const stable = (read: GlyphRead | null) =>
      JSON.stringify({...read, touches: undefined, selection: undefined})
    const hit = reads.find((read) => read.covered)
    if (hit) throw new Error(`${hit.by} covers target`)
    if (stable(first) !== stable(second))
      throw new Error('target moved across source reads')
    if (!second || 'refused' in second)
      throw new Error(second?.refused ?? 'not connected')
    for (const read of reads)
      if ('refused' in read) throw new Error(read.refused)
    if (JSON.stringify(reads[0]!.point) !== JSON.stringify(reads.at(-1)!.point))
      throw new Error('screen point moved')
    if (second.clipped) throw new Error('target clipped by visual viewport')
    const xml = sources.at(-1)!.xml
    const mapped = glyphPoint(
      page ? 0 : spec.at,
      second,
      ios ? iosFrame(xml) : androidFrame(xml),
      ios ? 1 : second.devicePixelRatio,
    )
    if ('refused' in mapped) throw new Error(mapped.refused)
    report.points = [mapped.point]
    before = await snapshot('begin', page ? spec.selector : undefined)
    report.before = before
    backend.markSent(spec.kind)
    report.sent = true
    const started = Date.now()
    try {
      await backend.send(mapped.point)
    } finally {
      report.gestureMs = Date.now() - started
      report.returnedAt = Date.now()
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
  const schedule = immediate ? [] : [300, 1500]
  const captures: Record<string, unknown>[] = []
  report.captures = captures
  const reads: unknown[] = []
  let nextRead = 0
  let settled = false
  let lastMenu: ReturnType<typeof inventory> | undefined
  while (!immediate && (schedule.length || (!settled && elapsed() < 5000))) {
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
      if (due === 1500) {
        capture.sourceMs = elapsed()
        try {
          const xml = await backend.source()
          writeArtifact(`${base}-after.xml`, xml)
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
  if (!immediate && !settled)
    report.settle = {settled, ms: Math.min(5000, elapsed()), reads}
  report.menuAfter = lastMenu
  try {
    const after = await snapshot('end')
    report.after = after
    report.focusLeft =
      after.events?.some(
        (event) => event.type === 'blur' && event.target === 'ed',
      ) ||
      (before?.activeElement === 'ed' && after.activeElement !== 'ed')
    if (page)
      report.arrived = after.events?.some(
        (event) => event.type === 'pointerdown' && event.onTarget,
      )
  } catch (error) {
    errors.push(String(error))
  }
  try {
    report.sourceStarts = sources.map((source) => source.started)
    for (const [index, source] of sources.entries())
      writeArtifact(`${base}-${index ? 'before2' : 'before'}.xml`, source.xml)
    writeArtifact(`${base}.json`, JSON.stringify(report))
  } catch (error) {
    errors.push(String(error))
  }
  return report
}
