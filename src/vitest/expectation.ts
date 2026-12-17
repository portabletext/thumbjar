// The page exceptions `test.fails` tests declare with `expectPageException`, and the decision on each once
// the test file ends. Vitest's `test.fails` takes any error as the expected failure, so a declaration is
// decided here, outside that inversion, from the record of the call it was declared for. The setup file
// writes the decision into the test's record and fails the file for one that was not met.
//
// A test that runs more than once, with `retry` or `repeats`, cannot use `expectPageException`: Vitest makes
// a new run of the same test object for each, and a call made between runs would escape the decision. The
// declaration is refused when it is made, and the decision refuses the test again from its task options and
// attempt count.

import type {RunnerTestCase, TestContext} from 'vitest'
import type {ChainState} from '../chain.ts'
import {taskCallIds, type DriverRun} from '../driver.ts'
import {
  matchesPattern,
  patternText,
  type CallRecord,
  type Expectation,
  type PagePattern,
} from '../records.ts'

/** One `expectPageException` call: the pattern, its chain, and the call once it settled. */
type Declaration = {
  pattern: PagePattern
  /** Why the declaration cannot be met whatever its call does, for one made wrongly. */
  misuse?: string
  state: ChainState
  settled?: {record: CallRecord; run: DriverRun | undefined}
}

/** What the test looked like when it ended, which nothing after that changes. */
type Frozen = {
  ran: boolean
  awaited: boolean
  settled: Declaration['settled']
  /** The ids of every call the test had made by then. */
  calls: string[]
  /** Whether the test's signal had aborted: a timeout, or a cancelled run. */
  aborted: boolean
  /** How the body ended, before `test.fails` inverts it. */
  body: 'passed' | 'failed' | 'other'
}

/** What a test declared, and how it looked when it ended. */
type Entry = {
  declarations: Declaration[]
  frozen?: Frozen
}

const entries = new WeakMap<object, Entry>()

// The driver's records of the calls that ended on a page exception their test declared and matched,
// which the setup file's page-exception gate lets through.
const accepted = new WeakSet<DriverRun>()

type DeclaringContext = Pick<TestContext, 'task' | 'signal' | 'onTestFinished'>

/** What the user sees when a test that runs more than once uses `expectPageException`. */
export const REPEAT_REFUSAL =
  "`expectPageException` can't be used in a test that runs more than once (retry or repeats); remove retry/repeats from this test."

/** Whether Vitest is set to run `task` more than once: its `retry` count or `repeats` is above zero. */
export function runsMoreThanOnce(task: {
  retry?: number | {count?: number}
  repeats?: number
}): boolean {
  const {retry} = task
  const count = typeof retry === 'number' ? retry : (retry?.count ?? 0)
  return count > 0 || (task.repeats ?? 0) > 0
}

/**
 * Declare `pattern` for the chain whose state is `state`, in the test that `context` belongs to, and
 * answer where its call settles.
 */
export function declare(
  context: DeclaringContext,
  pattern: PagePattern,
  state: ChainState,
  misuse: string | undefined,
): (record: CallRecord, run: DriverRun | undefined) => void {
  let entry = entries.get(context.task)
  if (entry === undefined) {
    const created: Entry = {declarations: []}
    entry = created
    entries.set(context.task, created)
    // Frozen as the test ends, before the settlement of a call its cleanup is still finishing can reach it.
    context.onTestFinished(() => {
      const first = created.declarations[0]
      const outcome = context.task.result?.state
      created.frozen = {
        ran: first?.state.ran ?? false,
        awaited: first?.state.awaited ?? false,
        settled: first?.settled,
        calls: [...taskCallIds(context.task)],
        aborted: context.signal.aborted,
        // Vitest runs this hook before it inverts a `test.fails` result.
        body:
          outcome === 'pass'
            ? 'passed'
            : outcome === 'fail'
              ? 'failed'
              : 'other',
      }
    })
  }
  const target = entry
  const declaration: Declaration = {
    pattern,
    state,
    ...(misuse === undefined ? {} : {misuse}),
  }
  target.declarations.push(declaration)
  return (record, driverRun) => {
    // A call that settles once its test ended is too late to count.
    if (target.frozen === undefined) {
      declaration.settled = {record, run: driverRun}
    }
  }
}

/** How many page exceptions `context`'s test declared so far. */
export function declarationCount(context: DeclaringContext): number {
  return entries.get(context.task)?.declarations.length ?? 0
}

/** Whether `run` ended on a page exception its test declared and matched. */
export function isAcceptedRun(run: DriverRun): boolean {
  return accepted.has(run)
}

type Judged = {
  decision: Expectation['decision']
  diagnostic?: string
  callId?: string
  run?: DriverRun
}

/**
 * The decision on `test`'s declaration, or `undefined` for a test that made none. Call it once the test
 * ended, so its final state is known. A call is accepted from then on only when the decision is `matched`.
 */
export function decide(test: RunnerTestCase): Expectation | undefined {
  const entry = entries.get(test)
  if (entry === undefined) {
    return undefined
  }
  const {pattern} = entry.declarations[0]!
  const result = test.result?.state
  // A declaration made wrongly, or a test that ran more than once, is rejected whatever state the test
  // ended in: a test that caught the refusal and skipped has not met its declaration. `not run` means the
  // declared call observed nothing: its chain never ran, or its call settled as `unsupported`. A call that
  // settled any other way is judged whatever state the test ended in.
  const refused = refusal(test, entry)
  if (
    refused === undefined &&
    result !== 'pass' &&
    result !== 'fail' &&
    observedNothing(entry)
  ) {
    return {pattern, decision: 'not run'}
  }
  const judged = refused ?? judge(test, entry)
  const declared = {
    pattern,
    ...(judged.callId === undefined ? {} : {callId: judged.callId}),
  }
  if (judged.decision === 'matched') {
    if (judged.run !== undefined) {
      accepted.add(judged.run)
    }
    return {...declared, decision: 'matched'}
  }
  return {
    ...declared,
    decision: judged.decision,
    diagnostic: `"${test.name}" expected a page exception matching ${patternText(pattern)}. ${judged.diagnostic}`,
  }
}

/** Whether the declared call of a valid declaration observed nothing: its chain never ran, or it was unsupported. */
function observedNothing({frozen}: Entry): boolean {
  // A test that never reached its end hook never ran far enough to declare a call.
  return (
    frozen === undefined ||
    !frozen.ran ||
    frozen.settled?.record.outcome === 'unsupported'
  )
}

/**
 * The rejection of a declaration that cannot be met whatever its test did, or `undefined` for a valid one.
 * A test is refused from its options, and again from its attempts, which is what remains if the options
 * were set some way the task does not show.
 */
function refusal(test: RunnerTestCase, entry: Entry): Judged | undefined {
  const {declarations} = entry
  if (runsMoreThanOnce(test) || (test.result?.attempts?.length ?? 1) > 1) {
    return {decision: 'rejected', diagnostic: REPEAT_REFUSAL}
  }
  if (declarations.length > 1) {
    return {
      decision: 'rejected',
      diagnostic: `\`expectPageException\` was called ${declarations.length} times; a test declares one.`,
    }
  }
  const [declaration] = declarations
  if (declaration!.misuse !== undefined) {
    return {decision: 'rejected', diagnostic: declaration!.misuse}
  }
  return undefined
}

/** The decision on a valid declaration in a test that ran, from what it looked like when it ended. */
function judge(test: RunnerTestCase, entry: Entry): Judged {
  const {frozen, declarations} = entry
  const [declaration] = declarations
  const {pattern} = declaration!
  if (frozen === undefined) {
    return {
      decision: 'rejected',
      diagnostic: 'Its test never reported that it ended.',
    }
  }
  if (!frozen.ran) {
    return {decision: 'rejected', diagnostic: 'Its chain never ran.'}
  }
  if (!frozen.awaited) {
    return {
      decision: 'rejected',
      diagnostic:
        'Its chain started `.run()` without awaiting what it returns.',
    }
  }
  if (frozen.settled === undefined) {
    return {decision: 'rejected', diagnostic: 'Its call never finished.'}
  }
  const {record, run: driverRun} = frozen.settled
  const callId = record.id
  const rejected = (diagnostic: string): Judged => ({
    decision: 'rejected',
    callId,
    diagnostic,
  })
  if (frozen.aborted) {
    return rejected('Its test timed out or was cancelled before it ended.')
  }
  if (frozen.calls.at(-1) !== record.id) {
    return rejected(
      'Another call was made after it; the expected call ends the test.',
    )
  }
  if (taskCallIds(test).length > frozen.calls.length) {
    return rejected('Another call was made after its test ended.')
  }
  if (record.state === 'page-exception') {
    if (!matchesPattern(pattern, record.pageException)) {
      return rejected(`The page threw ${record.pageException}.`)
    }
    if (frozen.body !== 'failed') {
      return rejected(
        frozen.body === 'passed'
          ? 'The test caught the exception and its body passed.'
          : 'The test caught the exception and was skipped; its body did not fail.',
      )
    }
    return {
      decision: 'matched',
      callId,
      ...(driverRun === undefined ? {} : {run: driverRun}),
    }
  }
  if (record.outcome === 'passed') {
    return {
      decision: 'missing',
      callId,
      diagnostic:
        frozen.body === 'other'
          ? 'The call completed without a page exception, and its test was skipped.'
          : 'The call completed without a page exception.',
    }
  }
  return rejected(
    `The call ended ${record.outcome === 'unsupported' ? 'unsupported' : (record.state ?? record.outcome)}: ${record.note ?? ''}`.trimEnd(),
  )
}
