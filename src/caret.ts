// Touches shared by Android and iOS: the caret tap, the tap, double tap and long press on one grapheme of the
// field's text, and the tap on a page element. One path places each: where the target is on the screen, why a finger may not go there,
// the touch itself, and the page's sight of the touch ending in the field. Each backend supplies the page
// reads, the native hierarchy and the touch.

import {
  readTarget,
  type CaretRead,
  type ClientRect,
  type GlyphRead,
  type PageRead,
  type TargetLine,
  type Touches,
} from './caret-page.ts'
import {iosBox, type Cover} from './coverage.ts'
import {PageExceptionError} from './device/cdp.ts'
import {isInstance} from './device/util.ts'
import {parseXml, nodeBounds} from './gboard/hierarchy.ts'
import {graphemeSelection} from './graphemes.ts'
import type {GraphemeSelection} from './steps.ts'

/** A native rectangle in screen units: pixels on Android, points on iOS. */
type Box = {left: number; top: number; right: number; bottom: number}

/**
 * The browser's web view and the editable nodes inside it, from the native hierarchy. `webViewIsViewport` says
 * the web view's box is exactly the area that shows the page, as Chrome's is on Android. Safari's web view on
 * iOS runs under the browser's bars, so its top is not where the page starts.
 */
export type NativeFrame = {
  webView?: Box
  editables: Box[]
  webViewIsViewport: boolean
}

/**
 * How often the step reads whether the page saw its touch end. It reads until it does, for as long as the
 * attempt lets the step run: the attempt's deadline or the test's abort stops it, through the backend's pause.
 */
const TOUCH_END_POLL_MS = 100

/** The page expression that reads the caret, {@link readTarget}: `null` while the page is not connected. */
export const READ_CARET = `(${readTarget.toString()})(null)`

/** The page expression that reads a grapheme index or a page selector: `null` while the page is not connected. */
export function readTargetExpression(at: number | string): string {
  return `(${readTarget.toString()})(${JSON.stringify(at)})`
}

/** The bridge's count of trusted touch ends in the field, `null` while the page is not connected. */
export const TOUCH_ENDS = '(window.__thumbjar?.touchEnds() ?? null)'

/**
 * The bridge's counts of touches in the field and the latest settled mark, `null` while the page is not
 * connected.
 */
export const TOUCHES =
  '(window.__thumbjar === undefined ? null : {ends: window.__thumbjar.touchEnds(), cancels: window.__thumbjar.touchCancels(), settled: window.__thumbjar.settled()})'

/**
 * Take a new settle mark on the page, which starts its count of quiet frames again from now, and answer it:
 * `null` while the page is not connected.
 */
export const SETTLE = '(window.__thumbjar?.settle() ?? null)'

/** The caret tap's label in its step's `keys`. */
export const CARET_KEY = 'caret'

/**
 * How long a long press holds the finger down. Long enough for both platforms' long press: on the P0 devices
 * Chrome on Android selected the word and opened its menu 490 ms into a 1000 ms hold, and Safari on iOS saw the
 * whole 1000 ms hold arrive, ending in a `pointerup` 1000 ms after its `pointerdown`.
 */
export const LONG_PRESS_MS = 1000

/** The step's refusal or failure, with the reason the step record shows: a fault of the driver's. */
export class CaretTapError extends Error {
  override name = 'CaretTapError'
}

/**
 * A refusal that is a mistake in the case rather than a limit of the driver's: text is selected, the field has
 * no caret or is an `input` or a `textarea`, the caret is not visible or something covers it, or the page's
 * `thumbjar/page` is older than the driver. The call fails on it as on a malformed step, and is not retried.
 */
export class CaretCaseError extends CaretTapError {
  override name = 'CaretCaseError'
}

/** A refusal of a page read or a mapping as the error it ends the step with, `step` naming the step. */
function refusal(
  step: string,
  {refused, caseMistake}: {refused: string; caseMistake: boolean},
): CaretTapError {
  const message = `${step} was refused: ${refused}`
  return caseMistake ? new CaretCaseError(message) : new CaretTapError(message)
}

/** Why a finger may not go to a target, and whether that is a mistake in the case. */
type Refusal = {refused: string; caseMistake: boolean}

function isRefusal(value: object): value is Refusal {
  return 'refused' in value
}

/** What a read says about where a finger goes: the target's line, named, and the field and viewport around it. */
type Target = {
  /** The target as it reads in a refusal: `the caret`, or a grapheme by its index and text. */
  name: string
  line: TargetLine
  field: ClientRect
  viewport: ClientRect & {scale: number}
  coveredBy?: string | undefined
}

/**
 * Where on the screen the finger goes for the caret `read` describes, in the screen units of `frame`, or why it
 * may not go there. `unit` is screen units per CSS pixel at scale 1: `devicePixelRatio` on Android, 1 on iOS.
 * It is {@link targetPoint} for the caret.
 */
export function caretPoint(
  read: Extract<CaretRead, {caret: unknown}>,
  frame: NativeFrame,
  unit: number,
): {point: [number, number]} | {refused: string; caseMistake: boolean} {
  return targetPoint(
    {...read, name: 'the caret', line: read.caret},
    frame,
    unit,
  )
}

/**
 * Where on the screen the finger goes for the middle of grapheme `read` describes, in the screen units of
 * `frame`, or why it may not go there. It is {@link targetPoint} for the grapheme.
 */
export function glyphPoint(
  at: number,
  read: Extract<GlyphRead, {glyph: unknown}>,
  frame: NativeFrame,
  unit: number,
): {point: [number, number]} | {refused: string; caseMistake: boolean} {
  return targetPoint(
    {
      ...read,
      name: `grapheme ${at} (${JSON.stringify(read.grapheme)})`,
      line: read.glyph,
    },
    frame,
    unit,
  )
}

/**
 * Where on the screen the finger goes for the middle of `target`'s line, in the screen units of `frame`, or why
 * it may not go there. `unit` is screen units per CSS pixel at scale 1: `devicePixelRatio` on Android, 1 on iOS.
 *
 * The middle must be inside the visual viewport, which excludes what the keyboard covers. The CSS point becomes
 * a screen point through an origin taken from the field's native bounds, on each axis from an edge the
 * hierarchy did not clip: either edge of a native box as long as the field's CSS box times the scale (iOS
 * reports a field's whole frame, off screen too), else an edge that is inside both the visual viewport and the
 * web view (Android clips a field to the web view). Failing both, a web view that is the viewport is the
 * origin itself. Safari's is not: after a scroll on iOS the page's content starts below the browser's bar, not
 * at the web view's top. With no origin the touch is refused, never guessed.
 */
function targetPoint(
  target: Target,
  frame: NativeFrame,
  unit: number,
): {point: [number, number]} | {refused: string; caseMistake: boolean} {
  const {line, field, viewport} = target
  const y = (line.top + line.bottom) / 2
  if (
    line.x < viewport.left ||
    line.x > viewport.right ||
    y < viewport.top ||
    y > viewport.bottom
  ) {
    return {
      refused: `${target.name} is not visible: it is at ${round(line.x)},${round(y)} and the visual viewport is ${describeBox(viewport)}, in CSS pixels`,
      caseMistake: true,
    }
  }
  if (target.coveredBy !== undefined) {
    return {
      refused: `${target.name} is covered by ${target.coveredBy}`,
      caseMistake: true,
    }
  }
  if (frame.webView === undefined) {
    return {refused: 'the native hierarchy has no web view', caseMistake: false}
  }
  const scale = unit * viewport.scale
  const width = round((field.right - field.left) * scale)
  const matches = matchingEditables(field, viewport, frame.editables, scale)
  const native = matches[0]
  if (native === undefined) {
    return {
      refused: `no native node in the web view has the field's width of ${width} screen units`,
      caseMistake: false,
    }
  }
  if (matches.length > 1) {
    return {
      refused: `${matches.length} native nodes in the web view have the field's width of ${width} screen units, so the driver cannot tell which one is the field`,
      caseMistake: false,
    }
  }
  let x = origin(
    [field.left, field.right],
    [viewport.left, viewport.right],
    [native.left, native.right],
    [frame.webView.left, frame.webView.right],
    viewport.left,
    scale,
  )
  let top = origin(
    [field.top, field.bottom],
    [viewport.top, viewport.bottom],
    [native.top, native.bottom],
    [frame.webView.top, frame.webView.bottom],
    viewport.top,
    scale,
  )
  if ((x === undefined || top === undefined) && frame.webViewIsViewport) {
    x ??= frame.webView.left
    top ??= frame.webView.top
  }
  if (x === undefined || top === undefined) {
    return {
      refused: `the field's ${x === undefined ? 'left and right' : 'top and bottom'} edges are both outside the screen, so there is no origin to place the target from`,
      caseMistake: false,
    }
  }
  return {
    point: [
      Math.round(x + (line.x - viewport.left) * scale),
      Math.round(top + (y - viewport.top) * scale),
    ],
  }
}

/**
 * The screen position of the visual viewport's start on one axis: from the field's native start when its native
 * extent is its CSS extent times `scale`, so nothing clipped it, else from the first edge of the field that is
 * inside the visual viewport in CSS and inside the web view natively, or `undefined` when there is none.
 */
function origin(
  [cssStart, cssEnd]: [number, number],
  [visibleStart, visibleEnd]: [number, number],
  [nativeStart, nativeEnd]: [number, number],
  [webStart, webEnd]: [number, number],
  viewportStart: number,
  scale: number,
): number | undefined {
  if (near(nativeEnd - nativeStart, (cssEnd - cssStart) * scale)) {
    return nativeStart - (cssStart - viewportStart) * scale
  }
  if (
    cssStart >= visibleStart &&
    cssStart <= visibleEnd &&
    nativeStart >= webStart &&
    nativeStart <= webEnd
  ) {
    return nativeStart - (cssStart - viewportStart) * scale
  }
  if (
    cssEnd >= visibleStart &&
    cssEnd <= visibleEnd &&
    nativeEnd >= webStart &&
    nativeEnd <= webEnd
  ) {
    return nativeEnd - (cssEnd - viewportStart) * scale
  }
  return undefined
}

/** Whether two lengths in screen units agree within 4 units and 2%, for rounding and the border. */
function near(native: number, expected: number): boolean {
  return Math.abs(native - expected) <= 4 + expected * 0.02
}

/**
 * The editable nodes whose width is the field's in screen units. Only one may match: the width does not tell
 * two editors of the same size apart, so more than one is no origin, as none is. A field cut off at either
 * side has no width to compare, so it matches nothing.
 */
function matchingEditables(
  field: ClientRect,
  viewport: ClientRect,
  editables: Box[],
  scale: number,
): Box[] {
  if (field.left < viewport.left || field.right > viewport.right) {
    return []
  }
  const width = (field.right - field.left) * scale
  return editables.filter((box) => near(box.right - box.left, width))
}

/** What a platform gives the caret tap. */
export type CaretBackend = {
  /** The caret, waiting for a page that is not connected. */
  read(): Promise<CaretRead>
  /** The browser's web view and editable nodes, from the native hierarchy. */
  frame(): Promise<NativeFrame>
  /** Screen units per CSS pixel at scale 1. */
  unit(read: Extract<CaretRead, {caret: unknown}>): number
  /** Mark the attempt's input sent, before the tap. */
  markSent(): void
  /** Tap once at `point`, never repeated, failing when the platform rejects it. */
  tap(point: [number, number]): Promise<void>
  /** The bridge's count of trusted touch ends in the field, or `null` while the page is not connected. */
  touchEnds(): Promise<number | null>
  /** The field's selection at a boundary, in graphemes. */
  selection(): Promise<GraphemeSelection | null>
  /** Wait `milliseconds`, rejecting once the attempt's deadline or the test's abort stops the step. */
  pause(milliseconds: number): Promise<void>
  /** Whether the attempt's deadline or the test's abort has stopped the step. */
  stopped(): boolean
  log(message: string): void
}

/** What a platform supplies for native gestures on a grapheme of the field's text. */
export type GlyphBackend = {
  /** Grapheme `at` of the field's text, waiting for a page that is not connected. */
  read(at: number): Promise<GlyphRead>
  /** The browser's web view and editable nodes, from the native hierarchy. */
  frame(): Promise<NativeFrame>
  /** Screen units per CSS pixel at scale 1. */
  unit(read: Extract<GlyphRead, {glyph: unknown}>): number
  /** Mark the attempt's input sent and record `label` in the step's keys, before the touch. */
  markSent(label: string): void
  /** Touch the screen at `point` once as `gesture`: a tap, a double tap, or a press held {@link LONG_PRESS_MS}. */
  touch(
    point: [number, number],
    gesture: 'tap' | 'doubleTap' | 'longPress',
  ): Promise<void>
  /**
   * The bridge's counts of touches in the field and its latest settled mark, or `null` while the page is not
   * connected.
   */
  touches(): Promise<Touches | null>
  /**
   * Take a new settle mark on the page, starting its count of quiet frames from now, and answer the mark, or
   * `null` while the page is not connected.
   */
  settle(): Promise<number | null>
  /** The field's selection at a boundary, in graphemes, which a double tap must leave non-empty. */
  selection(): Promise<GraphemeSelection | null>
  /** Wait `milliseconds`, rejecting once the attempt's deadline or the test's abort stops the step. */
  pause(milliseconds: number): Promise<void>
  /** Whether the attempt's deadline or the test's abort has stopped the step. */
  stopped(): boolean
  log(message: string): void
}

/** The parts of a backend the shared steps of every touch use. */
type Watch = Pick<CaretBackend, 'pause' | 'stopped'>

/**
 * Read where the finger goes, read the native hierarchy, map the target to the screen and read the page again,
 * refusing without touching unless both reads agree, so the page cannot have moved between the hierarchy and
 * the touch. `step` names the step in a refusal, and `same` says whether two reads agree.
 */
async function locate<Read extends object>(
  step: string,
  target: string,
  read: () => Promise<Read | Refusal>,
  frame: () => Promise<NativeFrame>,
  point: (
    read: Read,
    frame: NativeFrame,
  ) => {point: [number, number]} | Refusal,
  same: (a: Read, b: Read) => boolean,
): Promise<{read: Read; point: [number, number]}> {
  const first = await read()
  if (isRefusal(first)) {
    throw refusal(step, first)
  }
  const mapped = point(first, await frame())
  if (isRefusal(mapped)) {
    throw refusal(step, mapped)
  }
  const again = await read()
  if (isRefusal(again)) {
    throw refusal(step, again)
  }
  if (!same(first, again)) {
    throw new CaretTapError(
      `${step} was refused: the page changed while the driver read the native hierarchy, so the place to tap may no longer be ${target}`,
    )
  }
  return {read: again, point: mapped.point}
}

/**
 * Tap the field's caret: read it, read the native hierarchy, read the caret again and refuse without touching
 * unless both reads agree, so the page cannot have moved between the hierarchy and the tap. Then mark the input
 * sent, tap, wait for the page to see the touch end in the field, and fail when the selection moved from the
 * one the caret was read at.
 */
export async function tapCaret(backend: CaretBackend): Promise<void> {
  const {read: caret, point} = await locate<
    Extract<CaretRead, {caret: unknown}>
  >(
    'the caret tap',
    'the caret',
    () => backend.read(),
    () => backend.frame(),
    (read, frame) => caretPoint(read, frame, backend.unit(read)),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )
  backend.log(
    `caret at ${round(caret.caret.x)},${round((caret.caret.top + caret.caret.bottom) / 2)} CSS, tapping ${point.join(',')}`,
  )
  const before = graphemeSelection(caret.selection)
  backend.markSent()
  await backend.tap(point)
  await observe(
    backend,
    () => backend.touchEnds(),
    (count) => count > caret.touchEnds,
    'the tap was not observed in the field: no touch ended in it before the step was stopped',
    'the tap was not observed in the field: the page was not connected when the step was stopped',
  )
  const after = await backend.selection()
  if (!sameSelection(before, after)) {
    throw new CaretTapError(
      `the caret tap moved the selection from ${describeSelection(before)} to ${describeSelection(after)}`,
    )
  }
}

/**
 * Touch the middle of grapheme `at` of the field's text once: a tap, a double tap, or, as `longPress`, a press
 * held {@link LONG_PRESS_MS}. It reads the grapheme, the native hierarchy and the grapheme again, refusing without
 * touching unless both reads agree. Then it marks the input sent and touches. Once the native touch has returned,
 * it waits, for as long as the attempt lets the step run, until the page saw the touch end in the field, and then
 * takes a settle mark on the page and waits until the page rendered three frames in a row after that mark with no
 * selection change: frames rendered while the finger was still down do not count. That is an observed quiet
 * period, not a signal from the browser that the touch is done; a selection change later than it is recorded by
 * the next step's read, not this one's. Where the caret or the selection lands is the page's: the step's boundary
 * records it.
 *
 * A tap ends with a `pointerup`, and so does a double tap, once or twice by platform. A long press ends with a `pointerup` too on iOS, and with a `pointercancel`
 * on Android, where Chrome cancels the touch once it selected the word, about halfway through the hold, so the
 * long press waits for either.
 */
export async function touchGlyph(
  backend: GlyphBackend,
  at: number,
  name: 'tap' | 'doubleTap' | 'longPress',
): Promise<void> {
  const hold = name === 'longPress'
  const step = `the ${hold ? 'long press' : name === 'doubleTap' ? 'double tap' : 'tap'} at ${at}`
  const {read: glyph, point} = await locate<
    Extract<GlyphRead, {glyph: unknown}>
  >(
    step,
    `grapheme ${at}`,
    () => backend.read(at),
    () => backend.frame(),
    (read, frame) => glyphPoint(at, read, frame, backend.unit(read)),
    // The counts move as earlier touches end and settle, and the selection can move after the step before
    // settled, which this step then records; the place to touch is what must not.
    (a, b) =>
      JSON.stringify({...a, touches: undefined, selection: undefined}) ===
      JSON.stringify({...b, touches: undefined, selection: undefined}),
  )
  backend.log(
    `grapheme ${at} at ${round(glyph.glyph.x)},${round((glyph.glyph.top + glyph.glyph.bottom) / 2)} CSS, ${hold ? `holding ${LONG_PRESS_MS} ms` : name === 'doubleTap' ? 'double tapping' : 'tapping'} at ${point.join(',')}`,
  )
  const seen = glyph.touches
  const ended = (touches: Touches) =>
    touches.ends > seen.ends || (hold && touches.cancels > seen.cancels)
  backend.markSent(name)
  await backend.touch(point, name)
  await observe(
    backend,
    () => backend.touches(),
    ended,
    `${step} was not observed in the field: no touch ended in it before the step was stopped`,
    `${step} was not observed in the field: the page was not connected when the step was stopped`,
  )
  // The mark is taken after the native touch returned, so only frames the page renders from now on settle it.
  const mark = await observe(
    backend,
    () => backend.settle(),
    () => true,
    `the selection after ${step} was not observed: the page was not connected when the step was stopped`,
    `the selection after ${step} was not observed: the page was not connected when the step was stopped`,
  )
  await observe(
    backend,
    () => backend.touches(),
    (touches) => touches.settled >= mark,
    `the selection after ${step} did not settle before the step was stopped`,
    `the selection after ${step} was not observed: the page was not connected when the step was stopped`,
  )
  if (name === 'doubleTap') {
    // A double tap is sent to select text. The iOS simulator sometimes takes one as two taps that only place
    // the caret, though the page records a dblclick, so a double tap that left no text selected fails, once.
    const selection = await backend.selection()
    if (selection === null || selection.anchor === selection.focus) {
      throw new CaretTapError(
        `${step} selected no text: ${selection === null ? 'the selection is outside the field' : `the caret is at ${selection.anchor}`} after it`,
      )
    }
  }
}

/** What a platform supplies to tap a page element: the page reads, the native hierarchy, the touch and its arrival. */
type PageBackend = Watch &
  Pick<GlyphBackend, 'markSent' | 'touches' | 'settle'> & {
    read(selector: string): Promise<PageRead>
    sources(): Promise<[string, string]>
    frame(nodes: XmlNode[]): NativeFrame
    coverage(nodes: XmlNode[]): Cover[]
    unit(read: {devicePixelRatio: number}): number
    tap(point: [number, number]): Promise<void>
    arrived(): Promise<boolean | null>
  }

/** The bridge's answer to whether a trusted pointerdown reached the watched page target, `null` while unconnected. */
export const PAGE_ARRIVAL = '(window.__thumbjar?.pageArrival() ?? null)'

/**
 * Tap the middle of the one element `selector` matches. It reads the element, the native hierarchy twice and the
 * element again, and refuses without touching unless every read agrees and no menu, keyboard or other native
 * cover holds the point. Then it marks the input sent, taps, waits for a trusted pointerdown on the element or a
 * descendant, and for the page to settle after it, so the step's record is taken after the page reacted.
 */
export async function tapPage(
  backend: PageBackend,
  selector: string,
): Promise<void> {
  const step = `the page tap on ${JSON.stringify(selector)}`
  const read = await backend.read(selector)
  if (isRefusal(read)) {
    throw refusal(step, read)
  }
  const [first, second] = await backend.sources()
  const checkedPoint = (xml: string) => {
    const nodes = parseXml(xml)
    const mapped = targetPoint(
      {...read, name: selector},
      backend.frame(nodes),
      backend.unit(read),
    )
    if (isRefusal(mapped)) {
      throw refusal(step, mapped)
    }
    const [screenX, screenY] = mapped.point
    for (const {by, rect} of backend.coverage(nodes)) {
      if (
        screenX >= rect.left &&
        screenX <= rect.right &&
        screenY >= rect.top &&
        screenY <= rect.bottom
      ) {
        throw new CaretCaseError(
          `${step} was refused: ${by} [${rect.left},${rect.top},${rect.right},${rect.bottom}] covers the mapped point [${screenX},${screenY}]`,
        )
      }
    }
    return mapped.point
  }
  const point = checkedPoint(first)
  const next = checkedPoint(second)
  if (point[0] !== next[0] || point[1] !== next[1]) {
    throw new CaretTapError(
      `${step} was refused: the mapped point changed between the native reads, so the place to tap may no longer be the target`,
    )
  }
  const again = await backend.read(selector)
  if (isRefusal(again)) {
    throw refusal(step, again)
  }
  if (JSON.stringify(read) !== JSON.stringify(again)) {
    throw new CaretCaseError(
      `${step} was refused: the target or page geometry changed`,
    )
  }
  backend.markSent('tapPage')
  await backend.tap(point)
  const missing = `${step} at ${point.join(',')} received no trusted pointerdown on the target or a descendant`
  await observe(
    backend,
    () => backend.arrived(),
    (arrived) => arrived,
    missing,
    `${missing}: the page disconnected`,
  )
  // As after a tap on the field: frames rendered before this mark do not count, so the step's record is taken
  // once the page has had three quiet frames after the touch arrived.
  const mark = await observe(
    backend,
    () => backend.settle(),
    () => true,
    `the page after ${step} was not observed: the page was not connected when the step was stopped`,
    `the page after ${step} was not observed: the page was not connected when the step was stopped`,
  )
  await observe(
    backend,
    () => backend.touches(),
    (touches) => touches.settled >= mark,
    `the page after ${step} did not settle before the step was stopped`,
    `the page after ${step} was not observed: the page was not connected when the step was stopped`,
  )
}

/**
 * Read `count` until `done` holds for what it answers, for as long as the attempt lets the step run, and
 * answer that. When the attempt's deadline or the test's abort stops the wait, the step fails with
 * `unobserved`, or `disconnected` when the page was not connected at the last read, and what stopped it as the
 * cause.
 */
async function observe<Value>(
  backend: Watch,
  count: () => Promise<Value | null>,
  done: (value: Value) => boolean,
  unobserved: string,
  disconnected: string,
): Promise<Value> {
  let value: Value | null | undefined
  try {
    for (;;) {
      value = await count()
      if (value !== null && done(value)) {
        return value
      }
      await backend.pause(TOUCH_END_POLL_MS)
    }
  } catch (stopped) {
    // A page exception is the editor's own result, and any other error while the step still ran, such as a
    // lost device, is the driver's to classify: only a stop means the touch was not observed.
    if (isInstance(stopped, PageExceptionError) || !backend.stopped()) {
      throw stopped
    }
    throw new CaretTapError(value === null ? disconnected : unobserved, {
      cause: stopped,
    })
  }
}

function sameSelection(
  a: GraphemeSelection | null,
  b: GraphemeSelection | null,
): boolean {
  return a === null || b === null
    ? a === b
    : a.anchor === b.anchor && a.focus === b.focus
}

function describeSelection(selection: GraphemeSelection | null): string {
  if (selection === null) {
    return 'outside the field'
  }
  return selection.anchor === selection.focus
    ? `${selection.anchor}`
    : `${selection.anchor}–${selection.focus}`
}

function describeBox(box: ClientRect): string {
  return `${round(box.left)},${round(box.top)} to ${round(box.right)},${round(box.bottom)}`
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * The web view and editable nodes of an Android uiautomator dump: Chrome's `android.webkit.WebView` and the
 * `EditText` nodes inside it, in pixels. Chrome's address bar is an `EditText` too, outside the web view. The
 * web view is the area that shows the page: the P0 probe's touches landed where it put them, after a scroll
 * too.
 */
export function androidFrame(xml: string | XmlNode[]): NativeFrame {
  return nativeFrame(
    xml,
    true,
    (node) =>
      node.attrs.class === 'android.webkit.WebView' &&
      node.attrs.package === 'com.android.chrome',
    (node) => node.attrs.class === 'android.widget.EditText',
    (node) => {
      const [left, top, right, bottom] = nodeBounds(node)
      return {left, top, right, bottom}
    },
  )
}

/**
 * The web view and editable nodes of an iOS `mobile: source` XML: the first `XCUIElementTypeWebView` and the
 * `XCUIElementTypeTextView` nodes inside it, in points.
 */
export function iosFrame(xml: string | XmlNode[]): NativeFrame {
  return nativeFrame(
    xml,
    false,
    (node) => node.tag === 'XCUIElementTypeWebView',
    (node) => node.tag === 'XCUIElementTypeTextView',
    iosBox,
  )
}

type XmlNode = ReturnType<typeof parseXml>[number]

function nativeFrame(
  xml: string | XmlNode[],
  webViewIsViewport: boolean,
  isWebView: (node: XmlNode) => boolean,
  isEditable: (node: XmlNode) => boolean,
  box: (node: XmlNode) => Box,
): NativeFrame {
  const nodes = typeof xml === 'string' ? parseXml(xml) : xml
  const index = nodes.findIndex(isWebView)
  const web = nodes[index]
  if (web === undefined) {
    return {editables: [], webViewIsViewport}
  }
  const editables: Box[] = []
  for (const node of nodes.slice(index + 1)) {
    if (node.depth <= web.depth) {
      break
    }
    if (isEditable(node)) {
      editables.push(box(node))
    }
  }
  return {webView: box(web), editables, webViewIsViewport}
}
