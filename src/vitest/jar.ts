// The chain a device test builds with `jar(context)`: page actions and keyboard steps, in order, driven
// once by `.run()`. There is one builder per chain; `.thumb`, `.keys` and every other method return it, so
// the page side and the finger side are two typed views of the same object and a shared prefix never
// branches.

import type {TestContext} from 'vitest'
import {GUARDED_INSPECTION} from '../device/util.ts'
import {recordOpenChain} from '../driver.ts'
import type {Json, Run, Step} from '../steps.ts'
import {runSteps} from './run-steps.ts'

/**
 * The page side of a `jar(context)` chain: what `jar(context)` returns, to name it in a test helper.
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
 * The finger side of a `jar(context)` chain, which taps on the keyboard: what `.thumb` returns, to name it
 * in a test helper.
 *
 * @public
 */
export type Thumb = {
  /**
   * Tap one key per character of `letters`, named by its lowercase letter `a` to `z` (romaji on
   * Japanese). `.pick` or `.space` directly after it commits the word; without either it stays open.
   */
  keys(letters: string): Keys
  /** Tap the keys for `text`, case included, with no commit. */
  type(text: string): Thumb
  /** Tap Enter. */
  enter(): Thumb
  /** Tap Backspace `times` times. */
  backspace(times?: number): Thumb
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

/**
 * Start a chain of steps for the device project the test file runs in. End it with `.run()`: a chain the
 * test never runs fails the test.
 *
 * @example
 * ```ts
 * import {jar} from 'thumbjar'
 * import {expect, test} from 'vitest'
 *
 * test('Converting kyou to 今日 after existing text', async (context) => {
 *   const run = await jar(context).page('load', 'x').thumb.keys('kyou').pick('今日').enter().run()
 *   expect(run.text).toBe('x今日\n')
 * })
 * ```
 *
 * @public
 */
export function jar(context: TestContext): Jar {
  if (!isTestContext(context)) {
    throw new Error(
      '`jar` takes the context Vitest passes to the test: `test(name, async (context) => { await jar(context)…run() })`',
    )
  }
  const steps: Step[] = []
  let ran = false
  // Whether the promise `.run()` returned has settled.
  let settled = false
  // Whether the test awaited what `.run()` returned, or chained on it. Settling cannot tell: a run that
  // rejects at once settles before the test ends whether or not the test awaited it.
  let awaited = false
  // Whether the last call was `.keys`, so `.pick` or `.space` may commit its word.
  let afterKeys = false
  const add = (step: Step): Chain => {
    open()
    afterKeys = false
    steps.push(step)
    return chain
  }
  const open = () => {
    if (ran) {
      throw new Error(
        'This `jar(context)` chain already ran. Start another one with `jar(context)`.',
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
    run: () => {
      open()
      ran = true
      const result = runSteps(context, steps).finally(() => {
        settled = true
      })
      // A run the test never awaited fails the test below; this keeps its rejection from also being
      // reported as unhandled.
      result.catch(() => {})
      // The same shape as the promise Vitest returns for `expect(…).resolves`: every way to consume it
      // marks it awaited.
      const run: Promise<Run> = {
        // oxlint-disable-next-line unicorn/no-thenable -- it stands in for the promise it wraps, as Vitest does for `expect(…).resolves`
        then: (onFulfilled, onRejected) => {
          awaited = true
          return result.then(onFulfilled, onRejected)
        },
        catch: (onRejected) => {
          awaited = true
          return result.catch(onRejected)
        },
        finally: (onFinally) => {
          awaited = true
          return result.finally(onFinally)
        },
        [Symbol.toStringTag]: 'Promise',
      }
      return run
    },
  }
  // `test.fails` takes this error as its expected failure; the setup file fails the file for that test.
  context.onTestFinished(() => {
    if (ran && awaited && settled) {
      return
    }
    // Vitest runs this hook before it flips a `test.fails` result, so `pass` means the test body itself
    // passed.
    const passed = context.task.result?.state === 'pass'
    const sentence = !ran
      ? `A \`jar(context)\` chain in "${context.task.name}" never ran.`
      : !awaited
        ? `A \`jar(context)\` chain in "${context.task.name}" started \`.run()\` without awaiting what it returns.`
        : `A \`jar(context)\` chain in "${context.task.name}" started \`.run()\` but the test ended before it finished.`
    // A chain that never ran or a run never awaited is recorded whatever else failed, so a `test.fails`
    // test cannot pass on an unrelated error. An awaited run cut off by a timeout is the timeout's
    // failure, not an open chain.
    if (passed || !ran || !awaited) {
      recordOpenChain(context.task, sentence)
    }
    // A skipped test, or one that failed or timed out on its own, keeps its own outcome and error.
    if (!passed) {
      return
    }
    throw new Error(
      ran
        ? `${sentence} Await what \`.run()\` returns.`
        : `${sentence} End it with \`.run()\` and await what it returns.`,
    )
  })
  return chain
}

/**
 * Checks the public parts of `TestContext` that `jar` and `runSteps` use, so a chain started with anything
 * else fails before it can skip or record anything.
 */
function isTestContext(value: unknown): value is TestContext {
  if (
    (typeof value !== 'object' && typeof value !== 'function') ||
    value === null
  ) {
    return false
  }
  const context = value as Partial<Record<keyof TestContext, unknown>>
  return GUARDED_INSPECTION.guard(
    () =>
      context.signal instanceof AbortSignal &&
      typeof context.skip === 'function' &&
      typeof context.onTestFinished === 'function' &&
      typeof context.task === 'object' &&
      context.task !== null &&
      typeof (context.task as {name?: unknown}).name === 'string',
    false,
  )
}
