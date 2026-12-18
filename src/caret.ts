// The caret tap, shared by Android and iOS: where the field's caret is on the screen, why a finger may not go
// there, and the tap itself, which ends once the page saw the touch end in the field and fails when the
// selection moved. Each backend supplies the page reads, the native hierarchy and the tap.

import {readCaret, type CaretRead, type ClientRect} from './caret-page.ts'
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

/** The page expression for {@link readCaret}: `null` while the page is not connected. */
export const READ_CARET = `(${readCaret.toString()})()`

/** The bridge's count of trusted touch ends in the field, `null` while the page is not connected. */
export const TOUCH_ENDS = '(window.__thumbjar?.touchEnds() ?? null)'

/** The caret tap's label in its step's `keys`. */
export const CARET_KEY = 'caret'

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

/** A refusal of a page read or a mapping as the error it ends the step with. */
function refusal({
  refused,
  caseMistake,
}: {
  refused: string
  caseMistake: boolean
}): CaretTapError {
  const message = `the caret tap was refused: ${refused}`
  return caseMistake ? new CaretCaseError(message) : new CaretTapError(message)
}

/**
 * Where on the screen the finger goes for the caret `read` describes, in the screen units of `frame`, or why it
 * may not go there. `unit` is screen units per CSS pixel at scale 1: `devicePixelRatio` on Android, 1 on iOS.
 *
 * The caret must be inside the visual viewport, which excludes what the keyboard covers. The CSS point becomes
 * a screen point through an origin taken from the field's native bounds, on each axis from an edge the
 * hierarchy did not clip: either edge of a native box as long as the field's CSS box times the scale (iOS
 * reports a field's whole frame, off screen too), else an edge that is inside both the visual viewport and the
 * web view (Android clips a field to the web view). Failing both, a web view that is the viewport is the
 * origin itself. Safari's is not: after a scroll on iOS the page's content starts below the browser's bar, not
 * at the web view's top. With no origin the tap is refused, never guessed.
 */
export function caretPoint(
  read: Extract<CaretRead, {caret: unknown}>,
  frame: NativeFrame,
  unit: number,
): {point: [number, number]} | {refused: string; caseMistake: boolean} {
  const {caret, field, viewport} = read
  const y = (caret.top + caret.bottom) / 2
  if (
    caret.x < viewport.left ||
    caret.x > viewport.right ||
    y < viewport.top ||
    y > viewport.bottom
  ) {
    return {
      refused: `the caret is not visible: it is at ${round(caret.x)},${round(y)} and the visual viewport is ${describeBox(viewport)}, in CSS pixels`,
      caseMistake: true,
    }
  }
  if (read.coveredBy !== undefined) {
    return {
      refused: `the caret is covered by ${read.coveredBy}`,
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
      refused: `the field's ${x === undefined ? 'left and right' : 'top and bottom'} edges are both outside the screen, so there is no origin to place the caret from`,
      caseMistake: false,
    }
  }
  return {
    point: [
      Math.round(x + (caret.x - viewport.left) * scale),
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

/**
 * Tap the field's caret: read it, read the native hierarchy, read the caret again and refuse without touching
 * unless both reads agree, so the page cannot have moved between the hierarchy and the tap. Then mark the input
 * sent, tap, wait for the page to see the touch end in the field, and fail when the selection moved from the
 * one the caret was read at.
 */
export async function tapCaret(backend: CaretBackend): Promise<void> {
  const read = await backend.read()
  if ('refused' in read) {
    throw refusal(read)
  }
  const frame = await backend.frame()
  const target = caretPoint(read, frame, backend.unit(read))
  if ('refused' in target) {
    throw refusal(target)
  }
  const again = await backend.read()
  if ('refused' in again) {
    throw refusal(again)
  }
  if (!sameRead(read, again)) {
    throw new CaretTapError(
      'the caret tap was refused: the page changed while the driver read the native hierarchy, so the place to tap may no longer be the caret',
    )
  }
  backend.log(
    `caret at ${round(read.caret.x)},${round((read.caret.top + read.caret.bottom) / 2)} CSS, tapping ${target.point.join(',')}`,
  )
  const before = graphemeSelection(read.selection)
  backend.markSent()
  await backend.tap(target.point)
  await waitForTouchEnd(backend, read.touchEnds)
  const after = await backend.selection()
  if (!sameSelection(before, after)) {
    throw new CaretTapError(
      `the caret tap moved the selection from ${describeSelection(before)} to ${describeSelection(after)}`,
    )
  }
}

/** Whether two reads of the caret agree on everything the tap's point and its check come from. */
function sameRead(
  a: Extract<CaretRead, {caret: unknown}>,
  b: Extract<CaretRead, {caret: unknown}>,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Wait until the page counts a touch end past `seen`, for as long as the attempt lets the step run. When the
 * attempt's deadline or the test's abort stops the wait, the step fails saying the tap was not observed, with
 * what stopped it as the cause.
 */
async function waitForTouchEnd(
  backend: CaretBackend,
  seen: number,
): Promise<void> {
  let count: number | null = 0
  try {
    for (;;) {
      count = await backend.touchEnds()
      if (count !== null && count > seen) {
        return
      }
      await backend.pause(TOUCH_END_POLL_MS)
    }
  } catch (stopped) {
    // A page exception is the editor's own result, and any other error while the step still ran, such as a
    // lost device, is the driver's to classify: only a stop means the tap was not observed.
    if (isInstance(stopped, PageExceptionError) || !backend.stopped()) {
      throw stopped
    }
    throw new CaretTapError(
      count === null
        ? 'the tap was not observed in the field: the page was not connected when the step was stopped'
        : 'the tap was not observed in the field: no touch ended in it before the step was stopped',
      {cause: stopped},
    )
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
export function androidFrame(xml: string): NativeFrame {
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
export function iosFrame(xml: string): NativeFrame {
  return nativeFrame(
    xml,
    false,
    (node) => node.tag === 'XCUIElementTypeWebView',
    (node) => node.tag === 'XCUIElementTypeTextView',
    (node) => {
      const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(
        (name) => {
          const value = Number(node.attrs[name])
          if (node.attrs[name] === undefined || !Number.isFinite(value)) {
            throw new Error(
              `${node.tag} has no number in ${name}: ${String(node.attrs[name])}`,
            )
          }
          return value
        },
      ) as [number, number, number, number]
      return {left: x, top: y, right: x + width, bottom: y + height}
    },
  )
}

type XmlNode = ReturnType<typeof parseXml>[number]

function nativeFrame(
  xml: string,
  webViewIsViewport: boolean,
  isWebView: (node: XmlNode) => boolean,
  isEditable: (node: XmlNode) => boolean,
  box: (node: XmlNode) => Box,
): NativeFrame {
  const nodes = parseXml(xml)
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
