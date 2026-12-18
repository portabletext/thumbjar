// SCRATCH (gestures probe P0, branch scratch/gestures-probe, never merges). The page side and the mapping
// of the probe's `tapCaret`, `tap` and `longPress` steps, shared by Android and iOS: where a grapheme of
// the field's DOM text sits on the page, how that CSS point becomes a screen point, and the probe's
// selection settle. Every input to the mapping is returned so the run's records can show it.

import {parseXml, type XmlNode} from './gboard/hierarchy.ts'

/** What a touch step aims at: the grapheme at `at` in the field's DOM text, or the caret. */
export type TouchTarget = {at: number} | 'caret'

/** A native rectangle in screen units: Android pixels, iOS points. */
export type Box = {left: number; top: number; right: number; bottom: number}

/** The page's view of the target, every input to the mapping, or why the step refuses it. */
export type Geometry = {
  env: {
    viewport: {
      offsetLeft: number
      offsetTop: number
      pageLeft: number
      pageTop: number
      width: number
      height: number
      scale: number
    } | null
    devicePixelRatio: number
    innerWidth: number
    innerHeight: number
    outerWidth: number
    outerHeight: number
    screenWidth: number
    screenHeight: number
    availHeight: number
    scrollX: number
    scrollY: number
  }
  fieldRect: {
    left: number
    top: number
    right: number
    bottom: number
    width: number
    height: number
  }
  refused?: string
  graphemes?: number
  grapheme?: string
  utf16?: [number, number]
  rects?: Array<{left: number; top: number; width: number; height: number}>
  rect?: {left: number; top: number; width: number; height: number}
  /** The CSS client point the finger aims at. */
  point?: {x: number; y: number}
  /** The target's line in the field, counted from the first grapheme's line. */
  line?: number
  visible?: boolean
  hit?: string
  hitInField?: boolean
}

// A description of a node for the probe's logs.
const DESCRIBE = `(node) => { if (!node) return null; if (!(node instanceof Element)) return node.nodeName; return node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + (node.getAttribute('contenteditable') ? '[contenteditable]' : '') }`

/**
 * An expression for the page that answers `Geometry` for `target`, or `null` while the page is not
 * connected. It reads geometry with a `Range` and never applies one as the selection.
 */
export function geometryScript(target: TouchTarget): string {
  return `(() => {
  const target = ${JSON.stringify(target)}
  const describe = ${DESCRIBE}
  const jar = window.__thumbjar
  if (!jar) return null
  const field = jar.field()
  if (!field) return null
  const vv = window.visualViewport
  const viewport = vv ? {offsetLeft: vv.offsetLeft, offsetTop: vv.offsetTop, pageLeft: vv.pageLeft, pageTop: vv.pageTop, width: vv.width, height: vv.height, scale: vv.scale} : null
  const env = {viewport, devicePixelRatio, innerWidth, innerHeight, outerWidth, outerHeight, screenWidth: screen.width, screenHeight: screen.height, availHeight: screen.availHeight, scrollX, scrollY}
  const fr = field.getBoundingClientRect()
  const out = {env, fieldRect: {left: fr.left, top: fr.top, right: fr.right, bottom: fr.bottom, width: fr.width, height: fr.height}}
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    out.refused = 'touch on an input or a textarea is unsupported'
    return out
  }
  const nodes = []
  let text = ''
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push({node, start: text.length})
    text += node.data
  }
  // A start boundary belongs to the node it starts, an end boundary to the node it ends.
  const locate = (offset, end) => {
    for (const entry of nodes) {
      const length = entry.node.data.length
      if (end ? offset > entry.start && offset <= entry.start + length : offset >= entry.start && offset < entry.start + length) {
        return [entry.node, offset - entry.start]
      }
    }
    return null
  }
  const segments = [...new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(text)]
  out.graphemes = segments.length
  const rectOf = (index) => {
    const segment = segments[index]
    if (!segment) return null
    const start = locate(segment.index, false)
    const end = locate(segment.index + segment.segment.length, true)
    if (!start || !end) return null
    const range = document.createRange()
    range.setStart(start[0], start[1])
    range.setEnd(end[0], end[1])
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0).map((r) => ({left: r.left, top: r.top, width: r.width, height: r.height}))
    return {segment, rects}
  }
  const first = rectOf(0)?.rects[0]
  let rect
  let point
  if (target === 'caret') {
    const selection = getSelection()
    if (!selection || selection.rangeCount === 0 || !field.contains(selection.anchorNode)) {
      out.refused = 'no caret in the field'
      return out
    }
    if (!selection.isCollapsed) {
      out.refused = 'text is selected, so there is no caret to tap'
      return out
    }
    const range = selection.getRangeAt(0)
    const rects = [...range.getClientRects()].map((r) => ({left: r.left, top: r.top, width: r.width, height: r.height}))
    out.rects = rects
    if (rects.length > 0) {
      rect = rects[0]
      point = {x: rect.left, y: rect.top + rect.height / 2}
    } else {
      // A collapsed range at a text node's edge can have no rectangle: aim at the edge of the grapheme
      // beside the caret instead.
      const caretOffset = nodes.find((entry) => entry.node === range.startContainer)?.start
      const utf16 = caretOffset === undefined ? text.length : caretOffset + range.startOffset
      const before = segments.findLastIndex((segment) => segment.index < utf16)
      const beside = before >= 0 ? rectOf(before) : rectOf(0)
      const edge = beside?.rects.at(before >= 0 ? -1 : 0)
      if (!edge) {
        out.refused = 'the caret has no rectangle and no grapheme beside it'
        return out
      }
      rect = edge
      point = {x: before >= 0 ? edge.left + edge.width : edge.left, y: edge.top + edge.height / 2}
    }
  } else {
    if (!Number.isInteger(target.at) || target.at < 0 || target.at >= segments.length) {
      out.refused = 'at ' + target.at + ' is past the last grapheme (' + segments.length + ')'
      return out
    }
    const found = rectOf(target.at)
    if (!found || found.rects.length === 0) {
      out.refused = 'the grapheme at ' + target.at + ' has no rectangle'
      return out
    }
    out.grapheme = found.segment.segment
    out.utf16 = [found.segment.index, found.segment.index + found.segment.segment.length]
    out.rects = found.rects
    rect = found.rects.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
    point = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2}
  }
  out.rect = rect
  out.point = point
  out.line = first ? Math.round((rect.top - first.top) / Math.max(1, rect.height)) : null
  const vx = point.x - (viewport ? viewport.offsetLeft : 0)
  const vy = point.y - (viewport ? viewport.offsetTop : 0)
  out.visible = vx >= 0 && vy >= 0 && vx <= (viewport ? viewport.width : innerWidth) && vy <= (viewport ? viewport.height : innerHeight)
  const hit = document.elementFromPoint(point.x, point.y)
  out.hit = describe(hit)
  out.hitInField = hit !== null && field.contains(hit)
  if (!out.visible) out.refused = 'the target is not visible in the visual viewport'
  else if (!out.hitInField) out.refused = 'the target is covered by ' + out.hit
  return out
})()`
}

/**
 * Reset the probe's trusted-touch log, installing its listeners once: touch, pointer, contextmenu,
 * selectstart and selectionchange events anywhere in the document, with where they landed.
 */
export const PROBE_RESET = `(() => {
  const describe = ${DESCRIBE}
  if (!window.__probeTouch) {
    window.__probeTouch = []
    const at = (event) => event.clientX ?? event.changedTouches?.[0]?.clientX ?? null
    const atY = (event) => event.clientY ?? event.changedTouches?.[0]?.clientY ?? null
    for (const type of ['touchstart', 'touchend', 'touchcancel', 'pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'selectstart', 'selectionchange']) {
      document.addEventListener(type, (event) => {
        if (window.__probeTouch.length >= 200) return
        const field = window.__thumbjar?.field() ?? null
        const target = event.target
        window.__probeTouch.push({type, isTrusted: event.isTrusted, clientX: at(event), clientY: atY(event), pointerType: event.pointerType ?? null, inField: field !== null && target instanceof Node && field.contains(target), target: describe(target), t: Math.round(performance.now())})
      }, {capture: true, passive: true})
    }
  }
  window.__probeTouch.length = 0
  return Math.round(performance.now())
})()`

/** What the probe reads around a touch: the selection, focus, the DOM text and the touches the page saw. */
export const PROBE_READ = `(() => {
  const describe = ${DESCRIBE}
  const jar = window.__thumbjar
  if (!jar) return null
  const field = jar.field()
  if (!field) return null
  const active = document.activeElement
  return {selection: jar.selection(), activeElement: describe(active), activeInField: active !== null && field.contains(active), domText: field.textContent, t: Math.round(performance.now()), touches: [...(window.__probeTouch ?? [])]}
})()`

/** The field's selection, serialized, for the settle poll. */
export const SELECTION_NOW = `JSON.stringify(window.__thumbjar?.selection() ?? null)`

/**
 * The probe's settle, which measures and is not the design: read the selection every 100 ms until two
 * reads in a row agree, for at most 5 s.
 */
export async function settleSelection(
  read: () => Promise<string>,
  pause: (milliseconds: number) => Promise<void>,
): Promise<{settled: boolean; ms: number; reads: string[]}> {
  const started = Date.now()
  const reads = [await read()]
  for (;;) {
    await pause(100)
    reads.push(await read())
    const ms = Date.now() - started
    if (reads.at(-1) === reads.at(-2)) {
      return {settled: true, ms, reads: unique(reads)}
    }
    if (ms >= 5000) {
      return {settled: false, ms, reads: unique(reads)}
    }
  }
}

function unique(reads: string[]): string[] {
  return reads.filter((read, index) => index === 0 || read !== reads[index - 1])
}

/** The candidates for the screen point, and the one the finger goes to. */
export type Mapping = {
  /** Screen units per CSS pixel at scale 1: `devicePixelRatio` on Android, 1 on iOS. */
  unit: number
  /** The target in CSS pixels from the visual viewport's top left, times the visual viewport's scale. */
  visual: {x: number; y: number}
  candidates: Record<
    'field' | 'webView' | 'heuristic',
    {origin: [number, number]; point: [number, number]} | {missing: string}
  >
  /** Native field width over its CSS width times scale, which should equal `unit`. */
  measuredUnit: number | null
  source: 'field' | 'webView' | 'heuristic'
  point: [number, number]
}

/**
 * Map the target's CSS client point to the screen through the visual viewport: subtract its offset,
 * multiply by its scale and by `unit`, and add the screen position of the visual viewport's top left.
 * That origin comes from the native field's bounds against its CSS rectangle when an unclipped edge
 * allows it on each axis, else from the native web view's bounds, else from the screen-minus-viewport
 * height that Android's field tap uses. All three are returned.
 */
export function mapToScreen(
  geometry: Geometry,
  native: {field?: Box | undefined; webView?: Box | undefined},
  unit: number,
): Mapping {
  const {env, fieldRect} = geometry
  const vv = env.viewport ?? {
    offsetLeft: 0,
    offsetTop: 0,
    width: env.innerWidth,
    height: env.innerHeight,
    scale: 1,
  }
  const point = geometry.point!
  const visual = {
    x: (point.x - vv.offsetLeft) * vv.scale,
    y: (point.y - vv.offsetTop) * vv.scale,
  }
  const at = (origin: [number, number]) => ({
    origin,
    point: [
      Math.round(origin[0] + visual.x * unit),
      Math.round(origin[1] + visual.y * unit),
    ] as [number, number],
  })
  const candidates: Mapping['candidates'] = {
    field: {missing: 'no native field node'},
    webView: {missing: 'no native web view node'},
    heuristic: at([0, (env.screenHeight - env.innerHeight) * unit]),
  }
  let measuredUnit: number | null = null
  if (native.field) {
    const f = native.field
    const left = (fieldRect.left - vv.offsetLeft) * vv.scale
    const right = (fieldRect.right - vv.offsetLeft) * vv.scale
    const top = (fieldRect.top - vv.offsetTop) * vv.scale
    const bottom = (fieldRect.bottom - vv.offsetTop) * vv.scale
    const x =
      left >= 0
        ? f.left - left * unit
        : right <= vv.width * vv.scale
          ? f.right - right * unit
          : undefined
    const y =
      top >= 0
        ? f.top - top * unit
        : bottom <= vv.height * vv.scale
          ? f.bottom - bottom * unit
          : undefined
    if (left >= 0 && right <= vv.width * vv.scale && right > left) {
      measuredUnit = (f.right - f.left) / (right - left)
    }
    candidates.field =
      x === undefined || y === undefined
        ? {
            missing: `the field's native bounds are clipped on the ${x === undefined ? 'x' : 'y'} axis`,
          }
        : at([x, y])
  }
  if (native.webView) {
    candidates.webView = at([native.webView.left, native.webView.top])
  }
  const source =
    'point' in candidates.field
      ? 'field'
      : 'point' in candidates.webView
        ? 'webView'
        : 'heuristic'
  const chosen = candidates[source] as {point: [number, number]}
  return {
    unit,
    visual,
    candidates,
    measuredUnit,
    source,
    point: chosen.point,
  }
}

/** One native node, as the probe records it. */
export type NativeNode = Record<string, string> & {tag: string}

/**
 * The native web view and field of an Android uiautomator dump: Chrome's `android.webkit.WebView` and the
 * first `EditText` inside it. Chrome's compositor view holds the toolbar too, so it is not used.
 */
export function androidNative(xml: string): {
  webView?: Box
  field?: Box
  nodes: NativeNode[]
} {
  const nodes = parseXml(xml)
  const box = (node: XmlNode): Box => {
    const [left, top, right, bottom] = node.attrs
      .bounds!.replaceAll('][', ',')
      .replace(/^[[\]]+|[[\]]+$/g, '')
      .split(',')
      .map(Number) as [number, number, number, number]
    return {left, top, right, bottom}
  }
  const webIndex = nodes.findIndex(
    (node) =>
      node.attrs.class === 'android.webkit.WebView' &&
      node.attrs.package === 'com.android.chrome',
  )
  let field: Box | undefined
  if (webIndex >= 0) {
    const depth = nodes[webIndex]!.depth
    for (const node of nodes.slice(webIndex + 1)) {
      if (node.depth <= depth) {
        break
      }
      if (node.attrs.class === 'android.widget.EditText') {
        field = box(node)
        break
      }
    }
  }
  const web = webIndex >= 0 ? nodes[webIndex] : undefined
  return {
    ...(web === undefined ? {} : {webView: box(web)}),
    ...(field === undefined ? {} : {field}),
    nodes: nodes
      .filter((node) => node.tag === 'node')
      .map((node) => ({
        tag: node.tag,
        depth: String(node.depth),
        ...node.attrs,
      })),
  }
}

/**
 * The native web view and field of an iOS `mobile: source` XML: the first `XCUIElementTypeWebView` and the
 * first `XCUIElementTypeTextView` inside it, in points.
 */
export function iosNative(xml: string): {
  webView?: Box
  field?: Box
  nodes: NativeNode[]
} {
  const nodes = parseXml(xml)
  const box = (node: XmlNode): Box => {
    const x = Number(node.attrs.x)
    const y = Number(node.attrs.y)
    return {
      left: x,
      top: y,
      right: x + Number(node.attrs.width),
      bottom: y + Number(node.attrs.height),
    }
  }
  const webIndex = nodes.findIndex(
    (node) => node.tag === 'XCUIElementTypeWebView',
  )
  let field: Box | undefined
  if (webIndex >= 0) {
    const depth = nodes[webIndex]!.depth
    for (const node of nodes.slice(webIndex + 1)) {
      if (node.depth <= depth) {
        break
      }
      if (node.tag === 'XCUIElementTypeTextView') {
        field = box(node)
        break
      }
    }
  }
  return {
    ...(webIndex >= 0 ? {webView: box(nodes[webIndex]!)} : {}),
    ...(field === undefined ? {} : {field}),
    nodes: nodes.map((node) => ({
      tag: node.tag,
      depth: String(node.depth),
      ...node.attrs,
    })),
  }
}

/**
 * The native nodes in `after` that `before` does not hold, by everything but depth: what a touch added,
 * such as a selection menu, its items and any handle the hierarchy exposes. At most 80.
 */
export function addedNodes(
  before: NativeNode[],
  after: NativeNode[],
): NativeNode[] {
  const key = ({depth: _depth, ...node}: NativeNode) => JSON.stringify(node)
  const seen = new Set(before.map(key))
  return after.filter((node) => !seen.has(key(node))).slice(0, 80)
}

/** What a platform gives the probe's touch: page reads, native reads and the touch itself. */
export type TouchBackend = {
  platform: 'android' | 'ios'
  /** Evaluate a page expression and answer its value, waiting out a page that is not connected. */
  evaluate(expression: string): Promise<unknown>
  /** The native hierarchy: a uiautomator dump on Android, `mobile: source` on iOS. */
  source(): Promise<string>
  native(xml: string): {webView?: Box; field?: Box; nodes: NativeNode[]}
  /** Screen units per CSS pixel at scale 1. */
  unit(geometry: Geometry): number
  /** The screen's size in screen units, for the log. */
  screen(): Promise<unknown>
  keyboardVisible(xml: string): Promise<unknown>
  /** Mark the attempt's input sent and push the touch's label into the step's keys. */
  markSent(label: string): void
  /** The native touch, held `holdMs` for a long press. */
  touch(point: [number, number], holdMs: number | undefined): Promise<void>
  screenshot(base: string): Promise<void>
  write(path: string, data: string): void
  pause(milliseconds: number): Promise<void>
  log(message: string): void
}

/** How long a long press holds, per platform. */
export const LONG_PRESS_MS = {android: 1000, ios: 1000}

type Read = {
  selection: unknown
  activeElement: string | null
  activeInField: boolean
  domText: string | null
  t: number
  touches: unknown[]
}

/**
 * One probe touch step: read the target's geometry and every mapping input, refuse a target that is not
 * there or not visible without touching, else mark the input sent, touch, measure the selection's settle
 * and read the diagnostics. Writes `<base>-touch<position>.json` and the two hierarchies beside it, and
 * answers the record's `probe`. A refusal is recorded, not thrown, so an Android attempt is not retried
 * over it and the case still finishes; a failed touch throws after the input was marked sent.
 */
export async function runTouch(
  backend: TouchBackend,
  step: {type: 'tapCaret'} | {type: 'tap' | 'longPress'; at: number},
  base: string,
  position: number,
): Promise<Record<string, unknown>> {
  const file = `${base}-touch${position}`
  const probe: Record<string, unknown> = {step, platform: backend.platform}
  const save = () =>
    backend.write(`${file}.json`, JSON.stringify(probe, null, 2))
  const errors: string[] = []
  const attempt = async <T>(label: string, work: () => Promise<T>) => {
    try {
      return await work()
    } catch (error) {
      errors.push(`${label}: ${String(error)}`)
      return undefined
    }
  }
  await backend.evaluate(PROBE_RESET)
  const before = (await backend.evaluate(PROBE_READ)) as Read
  probe.before = before
  const xmlBefore = await backend.source()
  backend.write(`${file}-before.xml`, xmlBefore)
  const nativeBefore = parseNative(backend, xmlBefore, errors)
  const geometry = (await backend.evaluate(
    geometryScript(step.type === 'tapCaret' ? 'caret' : {at: step.at}),
  )) as Geometry
  probe.geometry = geometry
  probe.screen = await attempt('screen', () => backend.screen())
  probe.nativeBefore = {
    webView: nativeBefore.webView ?? null,
    field: nativeBefore.field ?? null,
  }
  probe.keyboardBefore = await attempt('keyboard', () =>
    backend.keyboardVisible(xmlBefore),
  )
  if (geometry.point !== undefined) {
    probe.mapping = mapToScreen(geometry, nativeBefore, backend.unit(geometry))
  }
  if (geometry.refused !== undefined) {
    probe.refused = geometry.refused
    probe.touched = false
    backend.log(`touch ${position} refused: ${geometry.refused}`)
    save()
    return summary(probe)
  }
  const mapping = probe.mapping as Mapping
  const holdMs =
    step.type === 'longPress' ? LONG_PRESS_MS[backend.platform] : undefined
  probe.holdMs = holdMs ?? null
  const label =
    step.type === 'tapCaret' ? 'tapCaret' : `${step.type}@${step.at}`
  backend.log(
    `touch ${position} ${label}: css ${JSON.stringify(geometry.point)} → screen ${mapping.point.join(',')} via ${mapping.source}`,
  )
  backend.markSent(label)
  probe.touched = true
  probe.sentAt = Date.now()
  await backend.touch(mapping.point, holdMs)
  probe.settle = await settleSelection(
    async () => String(await backend.evaluate(SELECTION_NOW)),
    backend.pause,
  )
  backend.log(`touch ${position} settle: ${JSON.stringify(probe.settle)}`)
  const after = (await backend.evaluate(PROBE_READ)) as Read
  probe.after = after
  probe.selectionMoved =
    JSON.stringify(before.selection) !== JSON.stringify(after.selection)
  const xmlAfter = await attempt('source after', () => backend.source())
  if (xmlAfter !== undefined) {
    backend.write(`${file}-after.xml`, xmlAfter)
    const nativeAfter = parseNative(backend, xmlAfter, errors)
    probe.nativeAfter = {
      webView: nativeAfter.webView ?? null,
      field: nativeAfter.field ?? null,
    }
    probe.keyboardAfter = await attempt('keyboard', () =>
      backend.keyboardVisible(xmlAfter),
    )
    // What the touch added to the hierarchy: a selection menu and its items, and handles if exposed.
    probe.addedNodes = addedNodes(nativeBefore.nodes, nativeAfter.nodes)
  }
  await attempt('screenshot', () => backend.screenshot(`${file}-after`))
  if (errors.length > 0) {
    probe.errors = errors
  }
  save()
  return summary(probe)
}

/** The native web view and field of `xml`, or none, with the parse error in `errors`, when it does not parse. */
function parseNative(
  backend: TouchBackend,
  xml: string,
  errors: string[],
): ReturnType<TouchBackend['native']> {
  try {
    return backend.native(xml)
  } catch (error) {
    errors.push(`native hierarchy: ${String(error)}`)
    return {nodes: []}
  }
}

/** The part of a probe that goes into the step's record; the whole of it is in the touch's JSON file. */
function summary(probe: Record<string, unknown>): Record<string, unknown> {
  const geometry = probe.geometry as Geometry
  const mapping = probe.mapping as Mapping | undefined
  const after = probe.after as Read | undefined
  const before = probe.before as Read
  return {
    refused: probe.refused ?? null,
    touched: probe.touched,
    grapheme: geometry.grapheme ?? null,
    line: geometry.line ?? null,
    cssPoint: geometry.point ?? null,
    screenPoint: mapping?.point ?? null,
    mappingSource: mapping?.source ?? null,
    candidates: mapping?.candidates ?? null,
    measuredUnit: mapping?.measuredUnit ?? null,
    viewport: geometry.env.viewport,
    scrollY: geometry.env.scrollY,
    selectionBefore: before.selection,
    selectionAfter: after?.selection ?? null,
    selectionMoved: probe.selectionMoved ?? null,
    settle: probe.settle ?? null,
    activeElement: after?.activeElement ?? before.activeElement,
    keyboardBefore: probe.keyboardBefore ?? null,
    keyboardAfter: probe.keyboardAfter ?? null,
    trustedTouches: (after?.touches ?? []).filter(
      (event) =>
        typeof event === 'object' &&
        event !== null &&
        (event as {type: string}).type !== 'selectionchange',
    ),
    addedNodes: probe.addedNodes ?? null,
    errors: probe.errors ?? null,
  }
}
