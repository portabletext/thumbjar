// A case is data: a list of steps that `jar(context).run()` drives on the keyboard, and one record per step
// of what the page held after it.

/** One `keydown`, `keyup`, input or composition event `connectJar` recorded on the page's field. */
export type PageEvent = {type: string; [key: string]: unknown}

/**
 * Where the selection sat in the field, in grapheme clusters from the start of the field's text: its
 * `value` for a `textarea` or an `input` and its text content otherwise. A `tap`, `doubleTap` or `longPress` step's `at`
 * counts graphemes the same way.
 */
export type GraphemeSelection = {anchor: number; focus: number}

/**
 * How a `compose` step ends: tap the conversion `candidate`, which fails the step when the keyboard does not
 * offer it, tap Space, or leave the word open for the next step.
 */
export type Commit = {candidate: string} | 'space' | 'none'

/**
 * A JSON value: what a page action takes, and what `getState` returns.
 *
 * @public
 */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | {readonly [key: string]: Json}

/**
 * One keyboard operation or named page action, as plain data for `jar(context).steps(list)`.
 *
 * - `compose` taps one key per character of `letters`, named by its lowercase letter `a` to `z` (romaji
 *   on Japanese), and ends with `commit`: tap the conversion `candidate`, tap Space, or leave the word
 *   open with `'none'`. Any other character in `letters` fails the test as a malformed step.
 * - `type` taps the keys for `text`, case included, and adds no commit. On iOS, a step can end `done` with
 *   the page having dropped the last key's input; check `events`/`stateAfter`.
 * - `enter` taps Enter, `backspace` taps Backspace `times` times, once by default.
 * - `page` calls the action the page registered under `name` with `args`.
 * - `tapCaret` taps the field's caret natively, so the keyboard sees a user's tap there. It fails without
 *   touching when text is selected, the field has no caret, the field is an `input` or a `textarea`, or the
 *   caret is not visible, and it fails when the tap moved the selection or never arrived in the field.
 * - `tapPage` taps the middle of the single top-document match for `selector`, refusing clipped or
 *   covered targets. It requires a trusted pointerdown there, not a click.
 * - `doubleTap` double taps as for `tap`. The platform chooses the selection, not necessarily a word. It
 *   fails when no text is selected in the field once the selection settled, which the iOS simulator
 *   sometimes leaves after a double tap; it is not repeated.
 * - `tap` taps the middle of grapheme `at` of the field's text natively, counting graphemes from 0, and
 *   `longPress` holds a finger there for the platform's long press. The page decides where the caret or the
 *   selection lands, which the step's `selectionAfter` records: on Android a long press selects the word, on
 *   iOS it places the caret, as on a real iPhone. Either fails without touching when the field has no
 *   grapheme `at`, the field is an `input` or a `textarea`, or the grapheme is not visible or something
 *   covers it, and fails when the touch never ended in the field.
 *
 * @public
 */
export type Step =
  | {
      type: 'compose'
      letters: string
      commit: {candidate: string} | 'space' | 'none'
    }
  | {type: 'type'; text: string}
  | {type: 'enter'}
  | {type: 'backspace'; times?: number}
  | {type: 'page'; name: string; args?: Json}
  | {type: 'tapCaret'}
  | {type: 'tap'; at: number}
  | {type: 'doubleTap'; at: number}
  | {type: 'tapPage'; selector: string}
  | {type: 'longPress'; at: number}

/**
 * `done` when the step ran, `failed` when it threw, which ends the attempt, and `skipped` for a step that
 * never ran because an earlier one failed.
 */
type StepStatus = 'done' | 'failed' | 'skipped'

/**
 * What one step did. Every step type has this shape.
 *
 * A step that failed has its `textAfter`, `selectionAfter` and `focusedAfter` from one read of the page
 * after the attempt stopped, so they show the page after the failure, not a boundary. A value that read
 * could not get stays `null`.
 *
 * A step that ran is bounded by two boundaries, each one page evaluation that returns the page's text,
 * the selection and its event count together. The first boundary is read after the field is focused,
 * right before the first step, and one more after every step, which is the next step's boundary before
 * it. The step's `events` are the events between its boundary before and its boundary after, so an
 * event the page recorded before the first boundary, while loading or focusing the field, is in no
 * record, and every other event is in exactly one.
 */
export type StepRecord = {
  /** The optional page state at this boundary, absent when no state could be read. */
  stateAfter?: Json
  type: Step['type']
  status: StepStatus
  /** Why the step is not `done`. */
  reason?: string
  /** The page's text at the boundary after the step, `null` for a step that did not run. */
  textAfter: string | null
  /**
   * The selection in the field at the boundary after the step, `null` when it is outside the field or the
   * step did not run.
   */
  selectionAfter: GraphemeSelection | null
  /**
   * Whether the field the case types into has focus at the boundary after the step, read in the same page
   * evaluation as `textAfter` and `selectionAfter`. `null` when it could not be read or the step did not
   * run.
   */
  focusedAfter: boolean | null
  /** The events the page recorded between the boundary before the step and the boundary after it. */
  events: PageEvent[]
  /**
   * The keys the driver tapped in the step, in order, the ones sent before it failed for a `failed` step. A
   * touch on the page is recorded by its step: `caret`, `tap`, `doubleTap`, `tapPage` or `longPress`.
   */
  keys: string[]
}

/**
 * The resolved inputs the driver backends use. `jar(context).run()` resolves these from the project context
 * and the chain's steps before passing them to a backend.
 *
 * @internal
 */
export type ResolvedRunOptions = {
  url: string
  keyboard: string
  layout?: string
  steps: Step[]
  out: string
  /**
   * The Android device every adb call of this call talks to, as the session names it. Without one, adb
   * uses its own default device.
   */
  serial?: string
  /** The simulator an iOS session opens on, and its iOS version, as the session names them. */
  udid?: string
  iosVersion?: string
  wdaPath?: string
  /** Where the Appium XCUITest server an iOS session opens through listens, as the session names it. */
  appiumUrl?: string
}

/**
 * One record per step and the page's state at the boundary after the last one. For a double tap, read
 * `selectionAfter` on that step: tapping a page control afterwards can move the selection or blur the field.
 *
 * @public
 */
export type Run = {
  /** The optional page state at the last boundary. */
  state?: Json
  steps: StepRecord[]
  /** The text at the last boundary. */
  text: string | null
  /**
   * The selection at the last boundary, `null` when it is outside the field. A case with no steps reads
   * one boundary, so its selection is the field's selection at that boundary.
   */
  selection: GraphemeSelection | null
  /**
   * The events from the first boundary to the last, the steps' `events` in order. An event the page
   * recorded before the first step's boundary is not in it.
   */
  events: PageEvent[]
}
