// The Vitest adapter over the core: `jar(context)` opens a chain against the session `thumbjar run`
// prepared, and adds what only the runner knows. A step the keyboard cannot drive skips the test with the
// note the core carries, and a chain the test left open fails it.

import type {TestContext} from 'vitest'
import type {ChainState, Jar} from '../chain.ts'
import {GUARDED_INSPECTION} from '../device/util.ts'
import {recordOpenChain, type DriverRun} from '../driver.ts'
import {driveChain, UnsupportedStepsError} from '../open-jar.ts'
import {
  isCompositionFailure,
  type CallRecord,
  type ExpectedFailure,
} from '../records.ts'
import {
  declarationCount,
  declare,
  repeatRefusal,
  runsMoreThanOnce,
} from './expectation.ts'

export type {Jar, Keys, Thumb} from '../chain.ts'

/**
 * Start a chain of steps for the device project the test file runs in. End it with `.run()`: a chain the
 * test never runs fails the test.
 *
 * @example
 * ```ts
 * import {jar} from 'thumbjar/vitest'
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
  return openChain(context).chain
}

/**
 * The exact failure a `test.fails` test expects from its last call.
 *
 * @public
 */
export type FailureExpectation =
  | {kind: 'page-exception'; message: RegExp}
  | {kind: 'conversion-row-gone'}
  | {kind: 'composition-split'}

/**
 * Start the last awaited chain of a `test.fails` test. Only the declared failure matches.
 * `composition-split` requires a second recorded start after a page step without a recorded
 * end for the open reading. Both composition results require Android Gboard ja-JP.
 *
 * @public
 */
export function expectFailure(
  context: TestContext,
  failure: FailureExpectation,
): Jar {
  if (!isTestContext(context)) {
    throw new Error(
      '`expectFailure` takes the context Vitest passes to the test.',
    )
  }
  if (
    failure &&
    typeof failure === 'object' &&
    !Array.isArray(failure) &&
    Object.hasOwn(failure, 'kind')
  ) {
    const keys = Reflect.ownKeys(failure)
    const {kind} = failure
    if (
      kind === 'page-exception' &&
      keys.length === 2 &&
      keys.includes('message')
    ) {
      const {message} = failure
      if (message instanceof RegExp) {
        return expectedChain(context, {kind, message}, '`expectFailure`')
      }
    } else if (isCompositionFailure(kind) && keys.length === 1) {
      return expectedChain(context, {kind}, '`expectFailure`')
    }
  }
  throw new TypeError(
    "`expectFailure` takes one kind: 'composition-split', 'conversion-row-gone', or 'page-exception' with a RegExp message.",
  )
}

/**
 * Start a chain, as {@link jar} does, whose call a `test.fails` test expects to end on a page exception
 * whose message matches `message`. Only that exception on that call is the test's expected failure: any
 * other ending, a call made after it, or a chain left open fails the test file, and a call that completes
 * lets the test pass, which `test.fails` reports as an unexpected pass. One per test, ending it.
 *
 * @example
 * ```ts
 * import {expectPageException} from 'thumbjar/vitest'
 * import {test} from 'vitest'
 *
 * test.fails('Enter in an empty list item', async (context) => {
 *   await expectPageException(context, /NotFoundError.*removeChild/)
 *     .page('load', '')
 *     .thumb.enter()
 *     .run()
 * })
 * ```
 *
 * @public
 */
export function expectPageException(
  context: TestContext,
  message: RegExp,
): Jar {
  if (!isTestContext(context)) {
    throw new Error(
      '`expectPageException` takes the context Vitest passes to the test: `test.fails(name, async (context) => { await expectPageException(context, /message/)…run() })`',
    )
  }
  if (!(message instanceof RegExp)) {
    throw new TypeError(
      '`expectPageException` takes the message it expects as a RegExp, such as `/removeChild/`',
    )
  }
  return expectedChain(
    context,
    {kind: 'page-exception', message},
    '`expectPageException`',
  )
}

/**
 * Start a `test.fails` chain whose last awaited call must end with the conversion row no longer shown
 * for an open Japanese composition on Android Gboard. On iOS a missing candidate remains a driver fault.
 *
 * @public
 */
export function expectConversionRowGone(context: TestContext): Jar {
  if (!isTestContext(context)) {
    throw new Error(
      '`expectConversionRowGone` takes the context Vitest passes to the test.',
    )
  }
  return expectedChain(
    context,
    {kind: 'conversion-row-gone'},
    '`expectConversionRowGone`',
  )
}

function expectedChain(
  context: TestContext,
  failure: FailureExpectation,
  helper: string,
): Jar {
  const expected: ExpectedFailure =
    failure.kind === 'page-exception'
      ? {
          kind: failure.kind,
          pattern: {
            source: failure.message.source,
            flags: failure.message.flags,
          },
        }
      : {kind: failure.kind}
  const misuse = !context.task.fails
    ? `${helper} only goes in a \`test.fails\` test.`
    : runsMoreThanOnce(context.task)
      ? repeatRefusal(helper)
      : declarationCount(context) > 0
        ? `${helper} was called again; a test declares one.`
        : undefined
  // A declaration made wrongly is recorded before it throws, so the setup file fails the file on it even
  // when `test.fails` takes the error as its expected failure or the test catches it.
  if (misuse !== undefined) {
    declare(
      context,
      expected,
      helper,
      {ran: false, awaited: false, settled: false},
      misuse,
    )
    throw new Error(misuse)
  }
  const {chain, state, settled} = openChain(context)
  settled.to = declare(context, expected, helper, state, undefined)
  return chain
}

/** The chain `jar` and the expectation helpers return, and the state the test's end reads. */
function openChain(context: TestContext): {
  chain: Jar
  state: ChainState
  settled: {to?: (record: CallRecord, run: DriverRun | undefined) => void}
} {
  const settled: {
    to?: (record: CallRecord, run: DriverRun | undefined) => void
  } = {}
  // The core's own chain, which the test's signal aborts and whose calls the driver reads back by Vitest's
  // test object. The core rejects a case the keyboard cannot drive with the note it carries; only the
  // runner can end a test as skipped, which is what `context.skip` does with it. Every other error is the
  // test's own and reaches it unchanged.
  const {chain, state} = driveChain({
    signal: context.signal,
    name: context.task.name,
    task: context.task,
    // The `onTestFinished` check below fails the test over a run nobody awaited, so the core leaves such
    // a run's rejection to it instead of to the process's unhandled rejection.
    reported: true,
    ended: (error: unknown) => {
      if (error instanceof UnsupportedStepsError) {
        context.skip(error.note)
      }
      throw error
    },
    settled: (record, run) => settled.to?.(record, run),
  })
  // `test.fails` takes this error as its expected failure; the setup file fails the file for that test.
  context.onTestFinished(() => {
    if (state.ran && state.awaited && state.settled) {
      return
    }
    // Vitest runs this hook before it flips a `test.fails` result, so `pass` means the test body itself
    // passed.
    const passed = context.task.result?.state === 'pass'
    const sentence = !state.ran
      ? `A \`jar(context)\` chain in "${context.task.name}" never ran.`
      : !state.awaited
        ? `A \`jar(context)\` chain in "${context.task.name}" started \`.run()\` without awaiting what it returns.`
        : `A \`jar(context)\` chain in "${context.task.name}" started \`.run()\` but the test ended before it finished.`
    // A chain that never ran or a run never awaited is recorded whatever else failed, so a `test.fails`
    // test cannot pass on an unrelated error. An awaited run cut off by a timeout is the timeout's
    // failure, not an open chain.
    if (passed || !state.ran || !state.awaited) {
      recordOpenChain(context.task, sentence)
    }
    // A skipped test, or one that failed or timed out on its own, keeps its own outcome and error.
    if (!passed) {
      return
    }
    throw new Error(
      state.ran
        ? `${sentence} Await what \`.run()\` returns.`
        : `${sentence} End it with \`.run()\` and await what it returns.`,
    )
  })
  return {chain, state, settled}
}

/**
 * Checks the public parts of `TestContext` that `jar` and the core use, so a chain started with anything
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
