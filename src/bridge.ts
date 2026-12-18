/// <reference lib="dom" />
import type {Json} from './steps.ts'

/**
 * What `connectJar` installs on `window.__thumbjar` for the drivers to read. Private to thumbjar: the
 * public types never name it, so a page cannot come to depend on it.
 */
export type Bridge = {
  /** The page's text, recorded events and optional state. */
  state: () => {text: string | null; events: unknown[]; state?: Json}
  /** Await the page's action `name`; a missing `args` arrives as `null`. */
  action: (name: string, args?: Json) => Promise<void>
  /** The field the keyboard types into. */
  field: () => HTMLElement
  /** The field's text and direction-aware selection in UTF-16 offsets, or `null` outside the field. */
  selection: () => {
    text: string | null
    anchor: number | null
    focus: number | null
  } | null
  /**
   * How many trusted touches have ended in the field since the page loaded: each touch's `pointerup` whose
   * target is in the field. The caret tap waits for it to grow, which says the page saw its finger lift. It is
   * not in the event log, so a test never sees it.
   */
  touchEnds: () => number
  /**
   * How many trusted touches in the field the browser cancelled since the page loaded: each one's
   * `pointercancel`, as Chrome on Android raises for a long press once it selected the word. A long press
   * waits for an end or a cancel. Not in the event log.
   */
  touchCancels: () => number
  /**
   * How many of the touch ends and cancels above the page has seen the selection settle after: it rendered
   * frames in a row with no trusted `selectionchange` since the ending and since any later `selectionchange`.
   * The touch steps wait for it to reach the endings they saw. Not in the event log.
   */
  touchesSettled: () => number
}
