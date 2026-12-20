// The chain a test builds: page actions and keyboard steps, in order, driven once by `.run()`. There is
// one builder per chain; `.thumb`, `.keys` and every other method return it, so the page side and the
// finger side are two typed views of the same object and a shared prefix never branches.
//
// The chain knows nothing of a test runner: what `.run()` drives its steps with is passed in, and the
// state it keeps is what a runner's adapter reads to fail a test that left a chain open.

import type {Json, Run, Step} from './steps.ts'

/**
 * The page side of a chain: what `openJar()` and `jar(context)` return, to name it in a test helper.
 *
 * @public
 */
export type Jar = {
  /** Call the action the page registered under `name`, with `args`. */
  page(name: string, args?: Json): Jar
  /** Switch to the keyboard. */
  readonly thumb: Thumb
  /** Append steps given as plain data. */
  steps(list: readonly Step[]): Jar
  /** Drive the chain's steps once and return what the page recorded. */
  run(): Promise<Run>
}

/**
 * The finger side of a chain, which taps on the keyboard: what `.thumb` returns, to name it in a test
 * helper.
 *
 * @public
 */
export type Thumb = {
  /**
   * Tap one key per character of `letters`, named by its lowercase letter `a` to `z` (romaji on
   * Japanese). Any other character fails the test as a malformed step: pass that text to `.type(text)`.
   * `.pick` or `.space` directly after it commits the word; without either it stays open.
   */
  keys(letters: string): Keys
  /**
   * Tap the keys for `text`, case included, with no commit. On iOS, a step can end `done` with the page
   * having dropped the last key's input; check `events`/`stateAfter`.
   */
  type(text: string): Thumb
  /** Tap Enter. */
  enter(): Thumb
  /** Tap Backspace `times` times. */
  backspace(times?: number): Thumb
  /**
   * Tap the field's caret on the screen, so the keyboard sees a user's tap there, as it does when a user taps
   * where the caret already is. The step fails without touching when text is selected, the field has no caret,
   * the field is an `input` or a `textarea`, or the caret is not visible, and fails when the tap moved the
   * selection or did not arrive in the field.
   */
  tapCaret(): Thumb
  /**
   * Tap the middle of grapheme `at` of the field's text on the screen, counting graphemes from 0 as
   * `selectionAfter` does. The page decides where the caret lands, which the step's `selectionAfter` records.
   * The step fails without touching when the field has no grapheme `at`, the field is an `input` or a
   * `textarea`, or the grapheme is not visible or something covers it, and fails when the touch did not end in
   * the field.
   */
  tap(at: number): Thumb
  /**
   * Double tap as for `.tap(at)`. The platform chooses the range recorded in `selectionAfter`. The step fails
   * when no text is selected in the field once the selection settled, which the iOS simulator sometimes leaves
   * after a double tap, and is not repeated.
   */
  doubleTap(at: number): Thumb
  /** Tap one unobstructed top-level match. A trusted pointerdown confirms arrival, not a click. */
  tapPage(selector: string): Thumb
  /**
   * Hold a finger on the middle of grapheme `at` of the field's text for the platform's long press, counting
   * graphemes from 0. The page decides what it selects, which the step's `selectionAfter` records: on Android
   * the word, on iOS nothing, as a long press in editable text on an iPhone places the caret. It fails as
   * `.tap(at)` does.
   */
  longPress(at: number): Thumb
  /** Call the action the page registered under `name`, with `args`, and switch back to the page side. */
  page(name: string, args?: Json): Jar
  /** Drive the chain's steps once and return what the page recorded. */
  run(): Promise<Run>
}

/**
 * The finger side right after `.keys`, where the word can be committed: what `.keys` returns, to name it in
 * a test helper.
 *
 * @public
 */
export type Keys = Thumb & {
  /** Tap the conversion candidate `candidate`. The step fails when the keyboard does not offer it. */
  pick(candidate: string): Thumb
  /** Tap Space. On Japanese iOS it then taps Return if the word is still being composed, to commit it. */
  space(): Thumb
}

type Chain = Jar & Keys

/** How far a chain got, which a runner's adapter reads to fail a test that left one open. */
export type ChainState = {
  /** Whether `.run()` was called. */
  ran: boolean
  /**
   * Whether the caller awaited what `.run()` returned, or chained on it. Settling cannot tell: a run that
   * rejects at once settles before the test ends whether or not the test awaited it.
   */
  awaited: boolean
  /** Whether the promise `.run()` returned has settled. */
  settled: boolean
}

/** What the caller around a chain says about itself, which the chain cannot know. */
export type ChainOptions = {
  /**
   * Whether the caller reports a run nobody awaited, as a runner's adapter does by failing its test. Then
   * the rejection of such a run is already reported, and the chain keeps it from being reported as
   * unhandled as well. Left out, a rejection nobody took reaches the process as an unhandled rejection,
   * which is the only report a chain without a runner around it has.
   */
  reported?: boolean
}

/**
 * A chain whose `.run()` hands its steps to `drive`. The `state` it answers beside it is live: a runner's
 * adapter reads it when the test ends, to catch a chain that never ran or a run nobody awaited.
 */
export function createChain(
  drive: (steps: Step[]) => Promise<Run>,
  options: ChainOptions = {},
): {
  chain: Jar
  state: ChainState
} {
  const steps: Step[] = []
  const state: ChainState = {ran: false, awaited: false, settled: false}
  // Whether the last call was `.keys`, so `.pick` or `.space` may commit its word.
  let afterKeys = false
  const add = (step: Step): Chain => {
    open()
    afterKeys = false
    steps.push(step)
    return chain
  }
  const open = () => {
    if (state.ran) {
      throw new Error(
        'This thumbjar chain already ran. Start another one to type again.',
      )
    }
  }
  const commit = (value: {candidate: string} | 'space'): Chain => {
    open()
    const last = steps.at(-1)
    if (!afterKeys || last?.type !== 'compose') {
      throw new Error(
        '`.pick` and `.space` commit the word `.keys` typed, so they go directly after `.keys`',
      )
    }
    afterKeys = false
    last.commit = value
    return chain
  }
  const page = (name: string, args?: Json): Chain =>
    add(args === undefined ? {type: 'page', name} : {type: 'page', name, args})
  const chain: Chain = {
    page,
    get thumb() {
      open()
      afterKeys = false
      return chain
    },
    steps: (list) => {
      open()
      afterKeys = false
      // `Array.from` keeps an empty slot as `undefined`, so the step check reports it.
      steps.push(...Array.from(list))
      return chain
    },
    keys: (letters) => {
      add({type: 'compose', letters, commit: 'none'})
      afterKeys = true
      return chain
    },
    pick: (candidate) => commit({candidate}),
    space: () => commit('space'),
    type: (text) => add({type: 'type', text}),
    enter: () => add({type: 'enter'}),
    backspace: (times = 1) => add({type: 'backspace', times}),
    tapCaret: () => add({type: 'tapCaret'}),
    tap: (at) => add({type: 'tap', at}),
    doubleTap: (at) => add({type: 'doubleTap', at}),
    tapPage: (selector) => add({type: 'tapPage', selector}),
    longPress: (at) => add({type: 'longPress', at}),
    run: () => {
      open()
      state.ran = true
      const result = drive(steps).finally(() => {
        state.settled = true
      })
      // A run the caller never awaited can fail its test where something around the chain reports one;
      // this keeps its rejection from also being reported as unhandled. Where nothing does, the
      // process's unhandled rejection is the only report there is, so the rejection is left to it.
      if (options.reported) {
        result.catch(() => {})
      }
      // The same shape as the promise Vitest returns for `expect(…).resolves`: every way to consume it
      // marks it awaited.
      const run: Promise<Run> = {
        // oxlint-disable-next-line unicorn/no-thenable -- it stands in for the promise it wraps, as Vitest does for `expect(…).resolves`
        then: (onFulfilled, onRejected) => {
          state.awaited = true
          return result.then(onFulfilled, onRejected)
        },
        catch: (onRejected) => {
          state.awaited = true
          return result.catch(onRejected)
        },
        finally: (onFinally) => {
          state.awaited = true
          return result.finally(onFinally)
        },
        [Symbol.toStringTag]: 'Promise',
      }
      return run
    },
  }
  return {chain, state}
}
