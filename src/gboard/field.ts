import {cdpEval} from '../device/cdp.ts'
import {sleep} from '../device/util.ts'

// A navigation can commit after the driver's readiness check passed on the old document, and a page can
// disconnect and connect again when it re-renders its field: `cdpEval` picks the first page target with
// the URL and has no document identity. So each expression looks the field up itself and returns `null`
// while the page is not connected, which the driver waits out.
const FIELD = `(window.__thumbjar?.field() ?? null)`

/** The center of `field`, an expression for an element or `null`, after stretching it to half the viewport. */
export function fieldRect(field: string): string {
  return `(() => { const field = ${field}; if (field === null) return null; field.style.minHeight = '50vh'; const rect = field.getBoundingClientRect(); return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, devicePixelRatio, innerHeight, screenHeight: screen.height}; })()`
}

export const FIELD_RECT = fieldRect(FIELD)

export const FOCUS_FIELD = `(() => { const field = ${FIELD}; if (field === null) return null; window.probeSnap?.('before-focus'); field.focus(); window.probeSnap?.('after-focus'); if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) { field.setSelectionRange(field.value.length, field.value.length); return; } const range = document.createRange(); range.selectNodeContents(field); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); window.probeSnap?.('after-collapse'); })()`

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
