// What `thumbjar run` reports once the command it started has exited: `verdict.json` and the lines of the
// job summary, built from `calls.jsonl`, `tests.jsonl` and the command's own status.
//
// Nothing of the runner reaches here. A runner's adapter wrote one line per test while the command ran,
// and the core wrote one per device call; the run reads both back and joins them by the call ids a test
// record carries. The verdict's shape is the released version 1, which this keeps whichever file it had.

import {createRequire} from 'node:module'
import {
  isCompositionFailure,
  matchesPattern,
  readCalls,
  readTests,
  type CallRecord,
  type Expectation,
  type TestRecord,
} from '../records.ts'
import {summaryLines, testOutcome, type Outcome} from '../summary.ts'
import {
  verdictTest,
  writeVerdict,
  type RanOn,
  type Verdict,
} from '../verdict.ts'

// Resolved by the package's own name, so it is found from `src` and from `dist` alike.
const {version} = createRequire(import.meta.url)('thumbjar/package.json') as {
  version: string
}

/**
 * The name a verdict entry carries for the call of a run whose command wrote no test records, and the one
 * for the command itself when it failed outside every call. Version 1 has no field for either, so both are
 * named as tests of a project and a file that are empty: there is no runner to have named one.
 */
const COMMAND_ENTRY = 'the command the run started'

/**
 * Write `<out>/verdict.json` from the records of this run and answer the job summary's lines, or
 * `undefined` when the run has no records at all to report, which is a run whose command never reached a
 * device and wrote no tests.
 *
 * With test records, from a runner whose adapter writes them, the verdict lists the tests exactly as the
 * Vitest setup file wrote them before: one entry per test, its outcome from its own state and the state of
 * the last call it made, and its artifacts from every call it made. `status`, the command's own, is not
 * read there, since a run under a test runner reports the runner's own tests, as it always has.
 *
 * Without them the command ran under a runner thumbjar has no adapter for, and the run has only the calls,
 * `status` and the device it prepared to go on: the verdict lists one entry per call, named as the call
 * was, and, when the command failed, one more for the command itself, so a non-zero status is never a
 * green verdict. Both use only version 1's own fields, with the empty project and file that say no runner
 * named either.
 */
export function writeReport({
  out,
  status,
  platform,
  ranOn,
}: {
  out: string
  /** The status the command the run started exited with. */
  status: number
  /**
   * The device the run prepared, which the entry for a failed command carries: a command that failed
   * before it typed left no call to read it off. Defaults to `android` for a run that never named one,
   * which is a run that failed before it prepared a device.
   */
  platform?: CallRecord['platform']
  /** What the prepared device ran, which every entry of this run carries. */
  ranOn?: RanOn
}): string | undefined {
  const calls = readCalls(out)
  const tests = readTests(out)
  const entries = (
    tests === undefined
      ? callEntries(calls, status, platform)
      : testEntries(tests, calls)
  ).map((each) =>
    ranOn === undefined ? each : {...each, entry: {...each.entry, ranOn}},
  )
  if (entries.length === 0) {
    return undefined
  }
  for (const group of byFile(entries)) {
    writeVerdict({
      outDir: out,
      root: group.root,
      project: group.project,
      file: group.file,
      thumbjar: version,
      tests: group.tests,
    })
  }
  return summaryLines(
    summaryFile(entries),
    entries.map(
      ({entry, duration, errorMessage, diagnostic, call, tapsName}) => ({
        name: entry.name,
        ...(duration === undefined ? {} : {duration}),
        ...(diagnostic === undefined ? {} : {diagnostic}),
        ...(errorMessage === undefined || call?.state === 'case-mistake'
          ? {}
          : {errorMessage}),
        ...(call?.pageException === undefined
          ? {}
          : {pageException: call.pageException}),
        reason:
          entry.outcome === 'expected failure' ? entry.reason : call?.reason,
        ...(tapsName === undefined || call?.taps === undefined
          ? {}
          : {taps: call.taps, tapsName}),
        outcome: entry.outcome,
      }),
    ),
    calls,
    ranOn === undefined
      ? undefined
      : {platform: entries[0]!.entry.platform, ranOn},
  )
}

/** One verdict entry with what the summary reads beside it, which the verdict has no field for. */
type Entry = {
  entry: Verdict['tests'][number]
  /** The project's root, which the verdict names the test file relative to. */
  root: string
  duration?: number
  errorMessage?: string
  /** Why the failure the test declared was not met. */
  diagnostic?: string
  /** The deciding call: an unaccepted page exception or composition failure, else a mistake in the case, else its last. */
  call?: CallRecord
  /** The test's own name without its suites, which heads its taps block, for a failed test. */
  tapsName?: string
}

/** The file the summary's counting line names: the one file of this run, or every file it ran. */
function summaryFile(entries: Entry[]): string {
  const files = [...new Set(entries.map(({entry}) => entry.file))].filter(
    (file) => file !== '',
  )
  return files.length === 1 ? files[0]! : files.join(', ')
}

/** The entries of a run under a runner whose adapter wrote one record per test. */
function testEntries(tests: TestRecord[], calls: CallRecord[]): Entry[] {
  const byId = new Map(calls.map((call) => [call.id, call]))
  return tests.map((test) => {
    const made = test.calls.flatMap((id) => {
      const call = byId.get(id)
      return call === undefined ? [] : [call]
    })
    const {accepted, diagnostic} = expectationOf(test, byId)
    // The call that decides the test's outcome and what the verdict says about the device: a page
    // exception or composition failure the test did not declare, which fails it wherever it came,
    // else a call that ended as a mistake in the case, which fails it the same way, else the call that
    // ended it.
    const unaccepted = made.find(
      (call) =>
        (call.state === 'page-exception' || isCompositionFailure(call.state)) &&
        !accepted?.includes(call),
    )
    const last =
      unaccepted ??
      made.find((call) => call.state === 'case-mistake') ??
      made.at(-1)
    // Whether any call ended as a mistake in the case, whichever call decides the test: an undeclared page
    // exception on another call takes the reason, not the failure.
    const mistaken = made.some((call) => call.state === 'case-mistake')
    // A test that neither passed nor failed ran nothing to have an outcome: skipped, todo, or skipped as
    // it ran for a case the keyboard cannot drive. Unless its declaration was refused, or a call it made
    // ended as a mistake in the case, which fail it whatever its state: a test that caught the refusal and
    // skipped is still a failed declaration, or a failed case.
    const outcome: Outcome | undefined =
      test.state === 'not run'
        ? diagnostic === undefined && !mistaken && !unaccepted
          ? undefined
          : 'failed'
        : unmet(
            testOutcome({
              passed: test.state === 'passed',
              fails: test.fails === true,
              state: last?.state,
              accepted: last !== undefined && accepted?.includes(last) === true,
            }),
            diagnostic,
          )
    return {
      entry: verdictTest({
        project: test.project,
        platform: test.platform,
        file: test.file,
        name: test.name,
        outcome,
        ...(test.errorMessage === undefined
          ? {errorMessage: undefined}
          : {errorMessage: test.errorMessage}),
        call: last,
        artifacts: [...new Set(made.flatMap((call) => call.artifacts))].sort(),
        diagnostic,
      }),
      root: test.root,
      ...(test.duration === undefined ? {} : {duration: test.duration}),
      ...(test.errorMessage === undefined
        ? {}
        : {errorMessage: test.errorMessage}),
      ...(diagnostic === undefined ? {} : {diagnostic}),
      ...(last === undefined ? {} : {call: last}),
      ...(test.state === 'failed' && last?.taps !== undefined
        ? {tapsName: test.shortName ?? test.name}
        : {}),
    }
  })
}

/**
 * The call whose failure `test` declared and matched, read back from the
 * records rather than taken on the adapter's word: the decision is `matched`, the test passed under
 * `test.fails`, and the call it names is the test's own last one and ended with the
 * declared result. Otherwise why the declaration was not met, for a test that made one.
 */
function expectationOf(
  test: TestRecord,
  byId: Map<string, CallRecord>,
): {accepted?: CallRecord[]; diagnostic?: string} {
  // Read at the data boundary: a record written by anything but this adapter may hold any JSON here.
  const stored: unknown = test.expectation
  if (stored === undefined) {
    return {}
  }
  const expectation =
    stored !== null && typeof stored === 'object' && !('kind' in stored)
      ? {kind: 'page-exception', ...stored}
      : stored
  const label =
    expectation !== null &&
    typeof expectation === 'object' &&
    'kind' in expectation &&
    isCompositionFailure(expectation.kind)
      ? `${expectation.kind} result`
      : 'page exception'
  if (!isExpectation(expectation)) {
    return {
      diagnostic: `"${test.name}" recorded a ${label} expectation that is not well formed.`,
    }
  }
  if (expectation.decision === 'not run') {
    // Only a test whose declared call observed nothing has nothing to decide: it is recorded as not run
    // and claimed no call, or its last claimed call is `unsupported`. One recorded as run, or whose last
    // call completed or threw, contradicts itself, and is not read as one that never declared.
    if (test.state !== 'not run') {
      return {
        diagnostic: `"${test.name}" recorded a ${label} expectation that its test's state contradicts: the decision is \`not run\` for a test that ran.`,
      }
    }
    const last = test.calls.at(-1)
    const record = last === undefined ? undefined : byId.get(last)
    return last === undefined || record?.outcome === 'unsupported'
      ? {}
      : {
          diagnostic: `"${test.name}" recorded a ${label} expectation that its calls contradict: the decision is \`not run\` for a test whose call observed the page.`,
        }
  }
  if (expectation.decision !== 'matched') {
    return {
      diagnostic:
        expectation.diagnostic ??
        `The ${label} "${test.name}" expected was ${expectation.decision}.`,
    }
  }
  // The final claimed call, looked up before unknown ids are dropped: a record that is missing cannot
  // establish that the expected call ended the test, nor that no other call threw.
  const call = byId.get(test.calls.at(-1) ?? '')
  return test.state === 'passed' &&
    test.fails === true &&
    test.calls.every((id) => byId.has(id)) &&
    call !== undefined &&
    call.id === expectation.callId &&
    call.state === expectation.kind &&
    (expectation.kind !== 'page-exception'
      ? call.platform === 'android' &&
        call.outcome === 'failed' &&
        (expectation.kind !== 'composition-split' ||
          (test.platform === 'android' && call.keyboard === 'ja-JP'))
      : matchesPattern(expectation.pattern, call.pageException))
    ? {accepted: [call]}
    : {
        diagnostic: `"${test.name}" recorded a matched ${label} that its calls do not show.`,
      }
}

const DECISIONS: readonly unknown[] = [
  'matched',
  'missing',
  'rejected',
  'not run',
]

/** Whether `value` has the shape of an {@link Expectation}, which only the adapter's own writer promises. */
function isExpectation(value: unknown): value is Expectation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const {kind, pattern, callId, decision, diagnostic} = value as Record<
    string,
    unknown
  >
  return (
    ((isCompositionFailure(kind) && pattern === undefined) ||
      (kind === 'page-exception' &&
        typeof pattern === 'object' &&
        pattern !== null &&
        typeof (pattern as Record<string, unknown>).source === 'string' &&
        typeof (pattern as Record<string, unknown>).flags === 'string')) &&
    (callId === undefined || typeof callId === 'string') &&
    DECISIONS.includes(decision) &&
    (diagnostic === undefined || typeof diagnostic === 'string')
  )
}

/**
 * `outcome`, or `failed` when the failure the test declared was not met and the outcome would
 * otherwise say the test did what it should. An inconclusive call, a lost device or a driver fault keeps
 * its own outcome, which says nothing about the page either way.
 */
function unmet(outcome: Outcome, diagnostic: string | undefined): Outcome {
  return diagnostic !== undefined &&
    (outcome === 'passed' || outcome === 'expected failure')
    ? 'failed'
    : outcome
}

/**
 * The entries of a run whose command wrote no test records. Each call is its own entry, and a command that
 * failed gets one of its own so the verdict is never green while the command was not.
 */
function callEntries(
  calls: CallRecord[],
  status: number,
  prepared: CallRecord['platform'] | undefined,
): Entry[] {
  const entries: Entry[] = calls.map((call) => {
    // A case the keyboard cannot drive never ran, as a skipped test never does.
    const outcome =
      call.outcome === 'unsupported'
        ? undefined
        : testOutcome({
            passed: call.outcome === 'passed',
            fails: call.fails === true,
            state: call.state,
          })
    // The taps go in the summary for a call that went wrong, as they do for a test that failed.
    const wentWrong =
      outcome !== undefined &&
      outcome !== 'passed' &&
      outcome !== 'expected failure'
    return {
      entry: verdictTest({
        project: '',
        platform: call.platform,
        file: '',
        name: call.name,
        outcome,
        errorMessage: call.note,
        call,
        artifacts: call.artifacts,
      }),
      root: '',
      duration: call.ended - call.started,
      ...(call.note === undefined ? {} : {errorMessage: call.note}),
      call,
      ...(wentWrong && call.taps !== undefined ? {tapsName: call.name} : {}),
    }
  })
  if (status === 0) {
    return entries
  }
  // The device the run prepared, which a command that failed before it typed left no call to name.
  const platform = calls[0]?.platform ?? prepared ?? 'android'
  return [
    ...entries,
    {
      entry: {
        project: '',
        platform,
        file: '',
        name: COMMAND_ENTRY,
        outcome: 'failed',
        reason: `the command exited with status ${status}`,
        artifacts: [],
      },
      root: '',
    },
  ]
}

/**
 * The entries grouped by the project and file they belong to, which is how `verdict.json` is written: its
 * merge replaces one file's entries of one project at a time, which is what a run over an out directory
 * another run's verdict is still in has to do.
 */
function byFile(entries: Entry[]): Array<{
  project: string
  file: string
  root: string
  tests: Verdict['tests']
}> {
  const groups = new Map<
    string,
    {project: string; file: string; root: string; tests: Verdict['tests']}
  >()
  for (const {entry, root} of entries) {
    const key = `${entry.project}\u0000${entry.file}`
    let group = groups.get(key)
    if (group === undefined) {
      group = {project: entry.project, file: entry.file, root, tests: []}
      groups.set(key, group)
    }
    group.tests.push(entry)
  }
  return [...groups.values()]
}
