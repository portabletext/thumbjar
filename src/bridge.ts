/// <reference lib="dom" />
import type {Json} from './steps.ts'
import type {Checkpoint} from './timeline-protocol.ts'

/**
 * What `connectJar` installs on `window.__thumbjar` for the drivers to read. Private to thumbjar: the
 * public types never name it, so a page cannot come to depend on it.
 */
export type Bridge = {
  timeline?: (request: Checkpoint) => string | null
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
   * Watch `element` for a trusted pointerdown on it or a descendant, clearing the last answer, and answer the
   * element's identity. Private to `.tapPage`, not in the event log, so a test never sees it.
   */
  watchPageTarget: (element: Element) => number
  /** Whether a trusted pointerdown reached the watched element since the watch began. Not in the event log. */
  pageArrival: () => boolean
  /**
   * How many trusted touches in the field the browser cancelled since the page loaded: each one's
   * `pointercancel`, as Chrome on Android raises for a long press once it selected the word. A long press
   * waits for an end or a cancel. Not in the event log.
   */
  touchCancels: () => number
  /**
   * Take a new mark and start counting quiet frames again from now, answering the mark. The tap and the long
   * press on a grapheme call it once the native touch returned and the page saw it end, and then wait until
   * `settled()` reaches the mark. Not in the event log.
   */
  settle: () => number
  /**
   * The latest mark from `settle()` after which the page rendered three frames in a row with no trusted
   * `selectionchange` and no touch ending: frames counted from the mark, so none rendered before it, as while
   * the finger was still down, count. An observed quiet period, not a signal that the browser finished.
   */
  settled: () => number
}
