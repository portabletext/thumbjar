import {CaretCaseError, type NativeFrame} from '../caret.ts'
import {cdpEval} from '../device/cdp.ts'
import {sleep} from '../device/util.ts'

// A navigation can commit after the driver's readiness check passed on the old document, and a page can
// disconnect and connect again when it re-renders its field: `cdpEval` picks the first page target with
// the URL and has no document identity. So each expression looks the field up itself and returns `null`
// while the page is not connected, which the driver waits out.
const FIELD = `(window.__thumbjar?.field() ?? null)`

export type FieldRect = {
  x: number
  y: number
  width: number
  height: number
  devicePixelRatio: number
  /** Where the visual viewport starts in client pixels: its page position less the scroll, as `placement()` reads it. */
  viewportLeft: number
  viewportTop: number
  scale: number
}

/** The box and viewport for `field`, an expression for an element or `null`. */
export function fieldRect(field: string): string {
  return `(() => {
    const field = ${field};
    if (field === null) return null;
    const {left, top, width, height} = field.getBoundingClientRect();
    const visual = window.visualViewport ?? null;
    const viewportLeft = visual === null ? 0 : visual.pageLeft - scrollX;
    const viewportTop = visual === null ? 0 : visual.pageTop - scrollY;
    const scale = visual === null ? 1 : visual.scale;
    return {x: left + width / 2, y: top + height / 2, width, height, devicePixelRatio, viewportLeft, viewportTop, scale};
  })()`
}

/**
 * The screen point, in pixels, of the middle of `field` from Chrome's web view in `frame`, by the same
 * arithmetic as the caret tap's fallback origin. Throws when the hierarchy has no web view, which is a
 * driver fault, or when the field has no area. A `userField` with no area is a mistake in the case
 * (`CaretCaseError`, not retried). The driver's own scratch field with none is a driver fault.
 * The scratch iframe's coordinates count as the top window's only because it is fixed and borderless at 0,0.
 */
export function fieldPoint(
  field: FieldRect,
  {webView}: NativeFrame,
  userField: boolean,
): [number, number] {
  if (webView === undefined) {
    throw new Error('the native hierarchy has no web view')
  }
  if (field.width < 1 || field.height < 1) {
    if (userField) {
      throw new CaretCaseError(
        'the field tap was refused: the field has no area to tap, so give it a size of at least one CSS pixel each way',
      )
    }
    throw new Error(
      'the scratch field has no area to tap, so the driver cannot reset the keyboard',
    )
  }
  const scale = field.devicePixelRatio * field.scale
  return [
    Math.round(webView.left + (field.x - field.viewportLeft) * scale),
    Math.round(webView.top + (field.y - field.viewportTop) * scale),
  ]
}

export const FIELD_RECT = fieldRect(FIELD)

export const FOCUS_FIELD = `(() => { const field = ${FIELD}; if (field === null) return null; field.focus(); if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) { field.setSelectionRange(field.value.length, field.value.length); } else { const range = document.createRange(); range.selectNodeContents(field); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); } if (typeof window.__thumbjar?.timeline === 'function') return 'timeline'; })()`

export const FIELD_FOCUSED = `(() => { const field = ${FIELD}; return field !== null && document.activeElement !== null && field.contains(document.activeElement); })()`

// The bridge reads below return `null` while the page is not connected, as the field expressions do, so
// the driver waits a page that re-mounts its field out; an exception the page's own hook or action throws
// still fails as a page exception.

/** The page's `state()`, or `null` while it is not connected. */
export const PAGE_STATE = `(window.__thumbjar?.state() ?? null)`

/** Await the page's action `name` with `args`: `undefined` once it settled, `null` while the page is not connected. */
export function pageAction(name: string, args: unknown): string {
  return `(window.__thumbjar?.action(${JSON.stringify(name)}, ${JSON.stringify(args)}) ?? null)`
}

/**
 * Evaluate a field expression or bridge read from this module until the page is connected and it no
 * longer returns `null`: 20 checks a second apart, then `NOT_CONNECTED`. `retry` is `cdpEval`'s.
 */
export async function evalOnField(
  expression: string,
  retry = true,
): Promise<unknown> {
  for (let check = 0; check < 20; check++) {
    const result = await cdpEval(expression, retry)
    if (result !== null) {
      return result
    }
    await sleep(1)
  }
  throw new Error(NOT_CONNECTED)
}

export const NOT_CONNECTED =
  "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into"
