// What a run leaves behind as it happens: one JSON line per device call in `<out>/calls.jsonl`, and one
// per test in `<out>/tests.jsonl` where a runner's adapter adds them. `thumbjar run` reads both once the
// command has exited and builds `verdict.json` and the job summary from them, so what a run reports comes
// from the calls and from whatever the runner recorded, not from one runner's own result objects.
//
// Append-only. Each line is written with a single `write` through a descriptor opened `O_APPEND`, which
// the kernel places at the end of the file as it happens, so the worker processes of one command write to
// one file without a lock and without losing each other's lines.
//
// A reader skips a line it cannot parse or whose version it does not know, since a file a killed worker
// left can end in half a record. That fragment has no newline after it, so the next worker's complete
// record lands on the same line behind it; the reader recovers that record rather than losing a call or a
// test a worker finished, since one worker dying is no reason to lose another worker's work.
//
// A file whose every line is skipped reads as no file at all. A writer makes the file as it appends its
// first record, so nothing readable in one means no record survived, never a writer with none to write.

import {appendFileSync, mkdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {PageEvent, StepRecord} from './steps.ts'

/** The shape this thumbjar writes and reads. A reader skips a line that holds another version. */
export const RECORD_VERSION = 1

/** The file every device call appends to, and the one a runner's adapter appends its tests to. */
export const CALLS_FILE = 'calls.jsonl'
export const TESTS_FILE = 'tests.jsonl'

/** The file `thumbjar run` builds from the records once the command it started has exited. */
export const VERDICT_FILE = 'verdict.json'

/** What the device of an Android run ran on, which `thumbjar prepare` writes for `thumbjar run` to read. */
export const RAN_ON_FILE = 'ran-on.json'

/**
 * What a run reads back to decide its verdict, and so what one invocation must never find another's: the
 * append-only records and the verdict built from them, which merges into whatever it finds. Everything
 * else in the out directory is an artifact a reader looks at, not an input to the verdict.
 */
export const VERDICT_INPUTS = [VERDICT_FILE, CALLS_FILE, TESTS_FILE]

/**
 * How a device call settled. `src/driver.ts` says when the driver reaches each. A call that never reached
 * the driver has no state: a case the keyboard cannot drive, which is `unsupported`, and a case with a
 * malformed step, which `failed` on its own mistake. `skipped` is the one state a call reaches that says
 * the case was not driven after all: Gboard found no key for a `type` character once its search ended,
 * which the pre-device check could not know, so the call skips its test as an `unsupported` case does.
 * `case-mistake` is a mistake in the case only the device shows, such as a caret tap with text selected: the
 * call `failed` on it as on a malformed step, and is not retried.
 */
export type CallState =
  | 'driving'
  | 'complete'
  | 'faulted'
  | 'aborted'
  | 'page-exception'
  | 'conversion-row-gone'
  | 'composition-split'
  | 'case-mistake'
  | 'inconclusive'
  | 'device-offline'
  | 'skipped'

/** The keys one step of a call's last attempt sent and the events the page recorded during it. */
export type CallTaps = Array<{
  keys: string[]
  events: Array<{
    type: string
    key?: string
    inputType?: string
    data?: string
  }>
}>

/** The first step of a call's last attempt that did not end `done`. `index` counts from 0. */
export type DivergingStep = {
  index: number
  type: StepRecord['type']
  status: StepRecord['status']
  reason?: string
  keys: string[]
  events: PageEvent[]
  textAfter: string | null
}

/**
 * One device call, written once it settles. Every reader of `calls.jsonl` alone can tell what the call
 * typed on and how it ended from `outcome` and `note`; the fields below them are the driver's own, which
 * `verdict.json` and the job summary are built from.
 */
export type CallRecord = {
  version: typeof RECORD_VERSION
  /** A new value for each call, which a test record names to claim the calls that were made for it. */
  id: string
  /** The call's name: the test's own name under a runner, else the one `openJar` was given. */
  name: string
  /** The call's artifact directory, relative to the out directory, for a call that claimed one. */
  directory?: string
  /** When the call was made and when it settled, in epoch milliseconds. */
  started: number
  ended: number
  platform: 'android' | 'ios'
  /** The keyboard the call typed on, and its layout where the platform has one. */
  keyboard: string
  layout?: string
  /**
   * How the call ended, in one word: `passed` for a call that returned what the page recorded, `failed`
   * for a page exception, `conversion-row-gone`, `composition-split`, a malformed step, or when
   * the device showed another mistake in the case, such as a caret tap with text selected,
   * `unsupported` for a case the keyboard cannot drive, which the pre-device check finds before the
   * device is touched and Gboard's search for a `type` character's key only on the device, and `driver
   * fault` for everything else, which says nothing about the page.
   */
  outcome: 'passed' | 'failed' | 'unsupported' | 'driver fault'
  /** Why it ended so, for an outcome other than `passed`: the note, the page's exception or the reason. */
  note?: string
  /**
   * The driver's own state, absent for a call that never reached the driver: an `unsupported` one the
   * pre-device check stopped, and a `failed` one whose case holds a malformed step. An `unsupported` one
   * Gboard's search stopped did reach the driver, and is `skipped`.
   */
  state?: CallState
  /** Whether the test the call was made for is marked `test.fails`. */
  fails?: true
  /** Why an `inconclusive`, `device-offline`, `case-mistake`, `conversion-row-gone` or `composition-split` call ended there. */
  reason?: string
  /** The page's exception, for a `page-exception` call. */
  pageException?: string
  /** The message of the error the call threw, or of the reason its test's timeout aborted with. */
  fault?: string
  /** Classified mistaps for which the call began its one retry. */
  mistapRetries?: number
  /** Whether `adb get-state` answered `device` after a timeout, or was stopped or skipped. */
  deviceAnswered?: true
  deviceUnconfirmed?: true
  taps?: CallTaps
  firstDivergingStep?: DivergingStep
  /** The files the call wrote, relative to the out directory, sorted. */
  artifacts: string[]
}

/**
 * One test of the command, as the runner's adapter knows it. Only the runner can say whether a test
 * passed, whether it was skipped, whether it is marked `test.fails` and what it failed on.
 */
export type TestRecord = {
  version: typeof RECORD_VERSION
  /** The runner's project that ran the test, empty for an unnamed one. */
  project: string
  platform: 'android' | 'ios'
  /** The test file, as the runner names it, relative to the project's root. */
  file: string
  /**
   * The directory `file` is named relative to. A verdict drops an entry whose test file no longer exists,
   * which it can only check from here.
   */
  root: string
  /** The test's name with the names of its suites. */
  name: string
  /** The test's own name without its suites, which heads its taps block in the job summary. */
  shortName?: string
  /** `not run` covers a skipped test, a todo and one skipped as it ran for a case the keyboard cannot drive. */
  state: 'passed' | 'failed' | 'not run'
  /** Whether the test is marked `test.fails`. */
  fails?: true
  /** How long the test took, in milliseconds. */
  duration?: number
  /** The test's first error. */
  errorMessage?: string
  /** The ids of the calls made for this test, in the order they were made. */
  calls: string[]
  /** A sentence per chain the test left open: never run, or run and never finished. */
  openChains?: string[]
  /** The failure the test declared, and what became of it. */
  expectation?: Expectation
}

/** A RegExp as a record holds it. */
export type PagePattern = {source: string; flags: string}

export type ExpectedFailure =
  | {kind: 'page-exception'; pattern: PagePattern}
  | {kind: 'conversion-row-gone'}
  | {kind: 'composition-split'}

export function isCompositionFailure(
  kind: unknown,
): kind is 'conversion-row-gone' | 'composition-split' {
  return kind === 'conversion-row-gone' || kind === 'composition-split'
}

/**
 * A failure a `test.fails` test declared for one call. `matched` when that call ended with the
 * declared failure, `missing` when it completed without one, `not run` when
 * the test or its call was skipped, and `rejected` for everything else: another exception, another
 * ending, a chain that never ran or was never awaited, a call made after it, or a declaration the test
 * should not have made. `diagnostic` says why, for every decision but `matched` and `not run`.
 */
export type Expectation = ExpectedFailure & {
  /** The id of the declared call, once it settled. */
  callId?: string
  decision: 'matched' | 'missing' | 'rejected' | 'not run'
  diagnostic?: string
}

/**
 * Whether `message` matches `pattern`, the same way for the runner that decides and for the report that
 * reads the decision back: a new RegExp each time, without `g` or `y`, so no `lastIndex` carries over.
 * A pattern that is not a valid RegExp as stored never matches.
 */
export function matchesPattern(pattern: unknown, message: unknown): boolean {
  if (
    typeof pattern !== 'object' ||
    pattern === null ||
    typeof (pattern as PagePattern).source !== 'string' ||
    typeof (pattern as PagePattern).flags !== 'string' ||
    typeof message !== 'string'
  ) {
    return false
  }
  const {source, flags} = pattern as PagePattern
  try {
    // The stored pattern as written, so a malformed one (`gg`, a repeated flag, a bad source) is refused
    // rather than repaired by the removal below.
    new RegExp(source, flags)
    return new RegExp(source, flags.replaceAll(/[gy]/g, '')).test(message)
  } catch {
    return false
  }
}

/** `pattern` as a RegExp literal, for a sentence. */
export function patternText({source, flags}: PagePattern): string {
  return `/${source}/${flags}`
}

/** Append `record` to `<out>/calls.jsonl`, for a call that has settled. */
export function appendCall(out: string, record: CallRecord): void {
  appendRecord(join(out, CALLS_FILE), record)
}

/** Append `record` to `<out>/tests.jsonl`, for a test that has ended. */
export function appendTest(out: string, record: TestRecord): void {
  appendRecord(join(out, TESTS_FILE), record)
}

/**
 * The calls of `<out>/calls.jsonl`, in the order they were written, or none when there is no file and
 * none when nothing in it could be read.
 */
export function readCalls(out: string): CallRecord[] {
  return readRecords<CallRecord>(join(out, CALLS_FILE)) ?? []
}

/**
 * The tests of `<out>/tests.jsonl`, or `undefined` when there is no file: the command ran under a runner
 * whose adapter writes none, and the run has only its calls and the command's own status to go on.
 *
 * A file holding no record a reader can take, a lone first record a killed worker never ended for
 * instance, answers `undefined` too. The adapter makes the file as it appends its first test, so nothing
 * readable in it means no test record survived, never a runner that ran no tests.
 */
export function readTests(out: string): TestRecord[] | undefined {
  return readRecords<TestRecord>(join(out, TESTS_FILE))
}

// One `write` of one line through `O_APPEND`, which is how two processes append to one file without
// losing a line. Writing a record is a diagnostic, so a failure to write one never fails the call it
// describes: the call's own answer is what the test asserts on.
function appendRecord(file: string, record: object): void {
  try {
    mkdirSync(join(file, '..'), {recursive: true})
    appendFileSync(file, `${JSON.stringify(record)}\n`)
  } catch (error) {
    console.warn(`${file} not written: ${String(error)}`)
  }
}

function readRecords<T extends {version: number}>(
  file: string,
): T[] | undefined {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  const records: T[] = []
  const lines = text.split('\n')
  // Every record ends with its newline, so what follows the last one is a write a killed worker never
  // finished. Whatever parses inside it is part of that record, never a record of its own.
  lines.pop()
  for (const line of lines) {
    if (line === '') {
      continue
    }
    const parsed = parseLine(line)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as {version?: unknown}).version === RECORD_VERSION
    ) {
      records.push(parsed as T)
    }
  }
  // A file only exists once a writer tried to append to it, so a file holding no record a reader can
  // take reads as no file at all: none of what was written survived, which is not the same as a writer
  // that had nothing to write.
  return records.length === 0 ? undefined : records
}

/**
 * The record a line holds, or `undefined` for a line that is not one.
 *
 * A worker killed mid-write leaves a fragment with no newline after it, and the next worker's complete
 * record lands on the same line behind that fragment. The whole line then parses as nothing, but the
 * record at its end is intact and is another worker's completed call or test, so it is recovered: the
 * fragment is a prefix of one `write`, so at most one record can follow it on the line, and that record
 * starts at the first `{` that opens text which parses on its own.
 */
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    // Every record is one JSON object, so a record after a fragment begins at a later `{`.
    for (let start = line.indexOf('{', 1); start !== -1;) {
      try {
        return JSON.parse(line.slice(start))
      } catch {
        start = line.indexOf('{', start + 1)
      }
    }
    return undefined
  }
}
