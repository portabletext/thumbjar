// `verdict.json` in the out directory: every test of the run, its outcome and why, in one file. Its shape
// is a released one, so it stays where a reader of an earlier thumbjar's out directory expects it. Nothing
// here is Vitest's: the writer hands it entries, whoever built them.

import {randomBytes} from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import {isAbsolute, join, relative, resolve, sep} from 'node:path'
import {stripVTControlCharacters} from 'node:util'
import {isCompositionFailure, VERDICT_FILE, type CallRecord} from './records.ts'
import type {PageEvent, StepRecord} from './steps.ts'
import {OUTCOMES, type Outcome} from './summary.ts'

/**
 * The shape of `verdict.json`, which `thumbjar run` writes to the out directory once the command it
 * started has exited. It holds every test of every test file the run ran so far, a file's entries
 * replaced when that file runs again in the same project, and an entry dropped once its test file no
 * longer exists.
 */
export type Verdict = {
  version: 1
  /** The thumbjar version that wrote the file. */
  thumbjar: string
  /** How many tests ended in each outcome, over every file. */
  counts: Record<Outcome, number>
  tests: Array<{
    /** The Vitest project that ran the test, empty for an unnamed one. */
    project: string
    /** The device the test ran on. */
    platform: 'android' | 'ios'
    /** The test file, as Vitest names it. */
    file: string
    /** The test's name with the names of its suites. */
    name: string
    /** The outcome the job summary counts the test by. Absent for a test that did not run, unless its declaration was refused. */
    outcome?: Outcome
    /**
     * Why it ended so, for a test that did not pass. For `inconclusive`, `device offline` and `driver
     * fault`, the driver's own reason when it gave one, else the message of the error the test's last
     * driver call threw, or the test's abort reason when it timed out before that call settled, never an
     * error the test raised after it caught that one. For `failed`, the page's
     * exception when the page threw while the driver typed, else the reason of a call that ended as a
     * mistake in the case, else the test's first error.
     */
    reason?: string
    /**
     * The first step of the last attempt that did not end `done`, when a step of that attempt failed and
     * the test's last call threw that failure. `index` counts from 0.
     */
    firstDivergingStep?: {
      index: number
      type: StepRecord['type']
      status: StepRecord['status']
      reason?: string
      keys: string[]
      events: PageEvent[]
      textAfter: string | null
    }
    /**
     * How many keys the driver tapped and how many events the page recorded in each step of the last
     * attempt of the test's last call.
     */
    taps?: Array<{keys: number; events: number}>
    /**
     * The files every driver call of the test wrote in this run, relative to the out directory. The list
     * is taken once the test's file ended, so a test its timeout cut off lists only the files its calls
     * wrote before then, and not those the driver's cleanup still writes afterwards, such as the iOS
     * page source, screenshot and step JSON.
     */
    artifacts: string[]
    /** What the run that wrote this entry ran on, as it read it from the device. */
    ranOn?: RanOn
  }>
}

/**
 * The versions a run ran on, read from the device, the simulator or the Appium server once the device was
 * prepared. A field is left out when its read failed or the platform has no such thing.
 */
export type RanOn = {
  /** Android's release and API level, `Android 16 (API 36)`, or the simulator's runtime, `iOS 26.2`. */
  os?: string
  /** Android's build fingerprint, or the simulator runtime's build, `23C54`. */
  build?: string
  /** The device model, `sdk_gphone64_x86_64`, or the simulator's device type, `iPhone 17 Pro`. */
  model?: string
  /** Gboard's version on Android, or the keyboards enabled on the simulator. */
  keyboard?: string
  /** Chrome's version on Android. */
  browser?: string
  /** The system image tag and revision of the `thumbjar` AVD, `google_apis_playstore` and `9`. */
  imageTag?: string
  imageRevision?: string
  /** The version of the Appium server the iOS run drove Safari through. */
  appium?: string
  /** The XCUITest driver's version, for an Appium server the run started. */
  driver?: string
}

const RAN_ON_FIELDS = [
  'os',
  'build',
  'model',
  'keyboard',
  'browser',
  'imageTag',
  'imageRevision',
  'appium',
  'driver',
] as const satisfies ReadonlyArray<keyof RanOn>

/** The {@link RanOn} fields of `value` that hold text, or `undefined` when it has none. */
export function parseRanOn(value: unknown): RanOn | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const ranOn: RanOn = {}
  for (const field of RAN_ON_FIELDS) {
    const text = value[field]
    if (typeof text === 'string' && text.trim() !== '') {
      ranOn[field] = text.trim()
    }
  }
  return Object.keys(ranOn).length > 0 ? ranOn : undefined
}

type VerdictTest = Verdict['tests'][number]

/**
 * What a verdict entry takes from the call that ended its test: the facts `calls.jsonl` holds, so an entry
 * is built the same way from a call this process made and from one a worker wrote a line for.
 */
export type EndingCall = Pick<
  CallRecord,
  | 'state'
  | 'reason'
  | 'note'
  | 'pageException'
  | 'fault'
  | 'taps'
  | 'firstDivergingStep'
>

/** A test's entry from its final result, the last driver call it made and the artifacts of all its calls. */
export function verdictTest({
  project,
  platform,
  file,
  name,
  outcome,
  errorMessage,
  call,
  artifacts,
  diagnostic,
}: {
  project: string
  platform: VerdictTest['platform']
  file: string
  name: string
  outcome: Outcome | undefined
  errorMessage: string | undefined
  /** The test's last driver call, which ended it. */
  call: EndingCall | undefined
  artifacts: string[]
  /** Why the failure the test declared was not met, the reason of a failed test. */
  diagnostic?: string | undefined
}): VerdictTest {
  const reason =
    outcome === 'failed' && diagnostic !== undefined
      ? diagnostic
      : reasonFor(outcome, errorMessage, call)
  return {
    project,
    platform,
    file,
    name,
    ...(outcome === undefined ? {} : {outcome}),
    ...(reason === undefined || reason === ''
      ? {}
      : {reason: stripVTControlCharacters(reason)}),
    ...(call?.firstDivergingStep === undefined
      ? {}
      : {firstDivergingStep: call.firstDivergingStep}),
    ...(call?.taps === undefined
      ? {}
      : {
          taps: call.taps.map((step) => ({
            keys: step.keys.length,
            events: step.events.length,
          })),
        }),
    artifacts,
  }
}

/**
 * The first step of `records` that did not end `done`, for the call whose attempt they are, in the shape a
 * verdict entry carries it. The writer of a call record works it out once, so every reader of the record
 * has it.
 */
export function divergingStep(
  records: StepRecord[] | undefined,
): CallRecord['firstDivergingStep'] {
  const index = records?.findIndex((record) => record.status !== 'done') ?? -1
  const diverging = records?.[index]
  return diverging === undefined
    ? undefined
    : {
        index,
        type: diverging.type,
        status: diverging.status,
        ...(diverging.reason === undefined ? {} : {reason: diverging.reason}),
        keys: diverging.keys,
        events: diverging.events,
        textAfter: diverging.textAfter,
      }
}

// The reason from the same source as the outcome, so it never contradicts it: an outcome the driver's call
// decided quotes the driver, whose reason can differ from the error an earlier attempt threw, else the
// fault the call threw. The test's own error is never used there: a test that caught the fault can fail
// on an unrelated assertion later. A call that ended as a mistake in the case is quoted the same way.
function reasonFor(
  outcome: Outcome | undefined,
  errorMessage: string | undefined,
  call: EndingCall | undefined,
): string | undefined {
  switch (outcome) {
    case 'inconclusive':
    case 'device offline':
    case 'driver fault':
      return call?.reason ?? call?.fault
    case 'failed':
      if (call && isCompositionFailure(call.state)) {
        return call.reason ?? errorMessage
      }
      return call?.state === 'page-exception'
        ? (call.pageException ?? errorMessage)
        : call?.state === 'case-mistake'
          ? (call.reason ?? call.note ?? errorMessage)
          : errorMessage
    // An expected failure is one the test declared, and matched; it includes the recorded reason.
    case 'expected failure':
      if (call && isCompositionFailure(call.state)) {
        return call.reason
      }
      return call?.state === 'page-exception' ? call.pageException : undefined
    default:
      return undefined
  }
}

/**
 * Write `tests` of `file` into `<outDir>/verdict.json`, in place of the entries an earlier run of `file`
 * in the same project left there, drop the entries of `project` whose test files no longer exist under
 * `root`, and count every outcome again. Another project's entries are kept as they are, since its root
 * can differ. Vitest runs a project's files one at a time but different projects at once, so the
 * read-merge-write holds `verdict.json.lock` and throws when it cannot get it within {@link LOCK_WAIT_MS}.
 */
export function writeVerdict({
  outDir,
  root,
  project,
  file,
  tests,
  thumbjar,
}: {
  outDir: string
  /** The directory Vitest names the test files of `project` relative to. */
  root: string
  project: string
  file: string
  tests: VerdictTest[]
  thumbjar: string
}): void {
  const path = join(outDir, VERDICT_FILE)
  mkdirSync(outDir, {recursive: true})
  withLock(`${path}.lock`, () =>
    mergeVerdict({path, root, project, file, tests, thumbjar}),
  )
}

function mergeVerdict({
  path,
  root,
  project,
  file,
  tests,
  thumbjar,
}: {
  path: string
  root: string
  project: string
  file: string
  tests: VerdictTest[]
  thumbjar: string
}): void {
  const earlier = existsSync(path) ? readVerdict(path) : undefined
  const all = [
    ...(earlier?.tests.filter(
      (test) =>
        insideRoot(root, test.file) &&
        (test.project !== project ||
          (test.file !== file && existsSync(resolve(root, test.file)))),
    ) ?? []),
    ...tests,
  ]
  const verdict: Verdict = {
    version: 1,
    thumbjar,
    counts: Object.fromEntries(
      OUTCOMES.map((outcome) => [
        outcome,
        all.filter((test) => test.outcome === outcome).length,
      ]),
    ) as Record<Outcome, number>,
    tests: all,
  }
  // A reader never sees half a file. The temporary name is unique and `wx` refuses an existing path, so a
  // file or symlink planted beside the verdict is never written through.
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(verdict, null, 2)}\n`, {
      flag: 'wx',
    })
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, {force: true})
    throw error
  }
}

const LOCK_WAIT_MS = 10_000
// A merge takes milliseconds, so a lock this old was left by a process that died holding it.
const LOCK_STALE_MS = 10_000

// Run `body` while holding the lock file `lock`, which `wx` creates only when no other process holds it.
function withLock(lock: string, body: () => void): void {
  const deadline = Date.now() + LOCK_WAIT_MS
  for (let delay = 1; ; delay = Math.min(delay * 2, 50)) {
    try {
      closeSync(openSync(lock, 'wx'))
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
    }
    // Undefined when the holder released it between the open and the stat: try again at once.
    const held = statSync(lock, {throwIfNoEntry: false})
    if (held === undefined) {
      continue
    }
    // Two writers that both find it stale can both remove it, the second the first one's new lock. That
    // needs a holder that died, so it is left to chance rather than guarded.
    if (Date.now() - held.mtimeMs > LOCK_STALE_MS) {
      rmSync(lock, {force: true})
      continue
    }
    if (Date.now() >= deadline) {
      throw new Error(`${lock} still held after ${LOCK_WAIT_MS} ms`)
    }
    // The merge is synchronous and so is the setup file's hook, so this blocks rather than awaits.
    Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      delay + Math.random() * delay,
    )
  }
  try {
    body()
  } finally {
    rmSync(lock, {force: true})
  }
}

// An earlier entry names its test file relative to its project's root. One that is absolute or climbs out
// of the root is not one thumbjar wrote, and the merge would probe a path outside the project for it.
function insideRoot(root: string, file: string): boolean {
  if (isAbsolute(file)) {
    return false
  }
  const path = relative(root, resolve(root, file))
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

// An unreadable file or one that is not a version 1 verdict is replaced.
function readVerdict(path: string): Verdict | undefined {
  let verdict: unknown
  try {
    verdict = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    console.warn(`${path} from earlier files not read: ${String(error)}`)
    return undefined
  }
  if (!isVerdict(verdict)) {
    console.warn(
      `${path} from earlier files is not a version 1 verdict, replaced`,
    )
    return undefined
  }
  return verdict
}

function isVerdict(value: unknown): value is Verdict {
  return (
    isRecord(value) &&
    value.version === 1 &&
    Array.isArray(value.tests) &&
    value.tests.every(isVerdictTest)
  )
}

// The fields the merge and the counts read. The rest is copied as the earlier file had it.
function isVerdictTest(value: unknown): value is VerdictTest {
  return (
    isRecord(value) &&
    typeof value.project === 'string' &&
    (value.platform === 'android' || value.platform === 'ios') &&
    typeof value.file === 'string' &&
    typeof value.name === 'string' &&
    (value.outcome === undefined ||
      (OUTCOMES as readonly unknown[]).includes(value.outcome)) &&
    Array.isArray(value.artifacts) &&
    value.artifacts.every((artifact) => typeof artifact === 'string')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
