// What `thumbjar run` reports once the command it started has exited: `verdict.json` and the lines of the
// job summary, built from `calls.jsonl`, `tests.jsonl` and the command's own status.
//
// Nothing of the runner reaches here. A runner's adapter wrote one line per test while the command ran,
// and the core wrote one per device call; the run reads both back and joins them by the call ids a test
// record carries. The verdict's shape is the released version 1, which this keeps whichever file it had.

import {createRequire} from 'node:module'
import {
  readCalls,
  readTests,
  type CallRecord,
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
    entries.map(({entry, duration, errorMessage, call, tapsName}) => ({
      name: entry.name,
      ...(duration === undefined ? {} : {duration}),
      ...(errorMessage === undefined ? {} : {errorMessage}),
      ...(call?.pageException === undefined
        ? {}
        : {pageException: call.pageException}),
      ...(call?.reason === undefined ? {} : {reason: call.reason}),
      ...(tapsName === undefined || call?.taps === undefined
        ? {}
        : {taps: call.taps, tapsName}),
      outcome: entry.outcome,
    })),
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
  /** The last call of the test, which ended it. */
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
    // The call that ended the test, which decides its outcome and what the verdict says about the device.
    const last = made.at(-1)
    // A test that neither passed nor failed ran nothing to have an outcome: skipped, todo, or skipped as
    // it ran for a case the keyboard cannot drive.
    const outcome: Outcome | undefined =
      test.state === 'not run'
        ? undefined
        : testOutcome({
            passed: test.state === 'passed',
            fails: test.fails === true,
            state: last?.state,
          })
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
      }),
      root: test.root,
      ...(test.duration === undefined ? {} : {duration: test.duration}),
      ...(test.errorMessage === undefined
        ? {}
        : {errorMessage: test.errorMessage}),
      ...(last === undefined ? {} : {call: last}),
      ...(test.state === 'failed' && last?.taps !== undefined
        ? {tapsName: test.shortName ?? test.name}
        : {}),
    }
  })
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
