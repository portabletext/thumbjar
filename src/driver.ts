// Type through Gboard's own keys into a page in Android Chrome and read the result back over CDP.
//
// A device test runs a `jar(context)` chain and asserts on what `.run()` returns. It goes through
// `drive`, which retries only driver faults, the way `strictRetry` allows. A
// classified mistap is a digit absent from the inputs in the typed text.

import {mkdirSync} from 'node:fs'
import {dirname, join, relative} from 'node:path'
import {CaretCaseError} from './caret.ts'
import {
  assertNoUnstoppedProcess,
  DeviceLost,
  ProcessNotStoppedError,
  runNotStrict,
  runStrict,
  thrownValue,
  unstoppedProcesses,
} from './device/adb.ts'
import {
  ATTEMPT_SECONDS,
  CLEANUP_SECONDS,
  DEVICE_STATE_READ_SECONDS,
  FAILURE_DUMP_SECONDS,
  FAULT_READ_SECONDS,
  FRESH_RESTART_SECONDS,
  SERVER_CLOSE_SECONDS,
} from './device/budget.ts'
import {PageExceptionError} from './device/cdp.ts'
import {Device} from './device/u2.ts'
import {
  collectArtifacts,
  currentInspection,
  currentSignal,
  describeError,
  GUARDED_INSPECTION,
  guardedErrorMessage,
  isInstance,
  phase,
  resetPhaseClock,
  runAbortable,
  runInspecting,
  runOnSerial,
  watchdog,
  withDeadline,
  type Inspection,
} from './device/util.ts'
import {unsupportedNote} from './gboard/support.ts'
import {
  adbLostDevice,
  ChromeNotRestarted,
  CompositionSplitError,
  ConversionRowGoneError,
  closeChrome,
  dumpFailure,
  MistapError,
  readDeviceState,
  runInChrome,
  stopChromeForRetry,
  withStepRecords,
  type AdbLoss,
  type AttemptHooks,
} from './gboard/typing.ts'
import {
  KeylessCharacterError,
  KeyUnavailableError,
  StaleKeyMapError,
  type KeyMap,
} from './key-map.ts'
import {composes} from './keyboard.ts'
import type {CallState} from './records.ts'
import {assertStepsWellFormed} from './step-shape.ts'
import type {ResolvedRunOptions, Run, StepRecord} from './steps.ts'

const WATCHDOG_SECONDS = ATTEMPT_SECONDS - 15

/**
 * The test a call belongs to. `skip` ends the test as skipped with `note` and does not return. `task` is
 * the test's identity in `driverRuns`; its name, and its project's name when it has one, name the call's
 * artifact directory.
 */
export type DeviceTest = {
  signal: AbortSignal
  skip(note: string): never
  task: {
    name: string
    fails?: boolean | undefined
    file?: {projectName?: string | undefined} | undefined
  }
  /**
   * Handed this call's record the moment the driver makes it, before any device work. The caller writes it
   * to `calls.jsonl` once the call settles. Two calls of one test can be in flight at once, so the record
   * reaches the caller rather than being looked up by the test afterwards.
   */
  onCall?: (run: DriverRun) => void
}

/**
 * The device's turn beyond this process: it runs `work` once nothing else is driving the device, and
 * releases it however `work` ends. Without one a call waits only for the calls of its own process.
 */
export type Turn = <T>(work: () => Promise<T>) => Promise<T>

/** One `jar(context).run()` call and how it ended. */
export type DriverRun = {
  test: string
  fails: boolean
  /** Classified mistaps for which this call began its one retry. */
  mistapRetries?: number
  /**
   * On iOS, one attempt ends `faulted` before a typing tap and `inconclusive` after one; aborts stay `aborted`.
   * `driving` until the driver returned a result and cleaned up, `faulted` when it ended on a driver fault,
   * after one attempt or two. A second attempt's timeout before any input stays `faulted` whatever `adb get-state`
   * answers, unless the read completed with an answer other than `device`, and carries neither marker below.
   * One after input ends `inconclusive` instead, and is marked `deviceUnconfirmed` when the first attempt
   * already used the call's one state read.
   * `aborted` when the test timed out or was cancelled first, and no later cleanup changes it. A timeout while
   * the driver still decides whether to retry a first attempt's fault before any input ends on what that fault would end the call on if it were final instead: `inconclusive` for a
   * timeout and `faulted` for any other fault.
   * `case-mistake` when a step found a mistake in the case only the device shows, such as a caret tap with
   * text selected. It fails the case as a malformed step does, and the call does not retry it.
   * `page-exception` when an expression threw in the page, which can be an editor result and is never
   * retried. It takes precedence over every other state here, including when the read of the page after
   * a failed step raised it.
   * `conversion-row-gone` when the conversion row is no longer shown for an open reading on Japanese
   * Gboard. The call fails without a retry.
   * `composition-split` when a second start is recorded after a page step without a recorded end
   * for the open reading on Japanese Gboard. The call fails without a retry.
   * `skipped` when a `type` step named a character the keyboard has no key for, which Gboard knows only
   * once its search of the rich-symbol pages ended. The call skips its test and is never retried, unless
   * the read of the page after that failure raised an exception, which the call ends on and fails on.
   * `inconclusive`, when a driver fault came after the attempt sent input, which
   * may still reach a page a retry would type into, when the restart before the retry could not show
   * a fresh Chrome, or when the test timed out while the driver decided whether to retry a first attempt's
   * timeout before any input, or after a classified mistap on the second attempt. A first classified
   * mistap is retried once. A timeout before the second attempt begins, including during the restart,
   * also ends `inconclusive` with the mistap message. An inconclusive call says nothing about the page.
   * `device-offline`, when an adb call of any step failed on adb's own error for a
   * lost device, the restart's force-stop included, which its `reason` quotes, or timed out and the `adb get-state` read for that timeout completed with an
   * answer other than `device`. It is never retried on that device.
   */
  state: CallState
  /** The page's exception, for a `page-exception` run. */
  pageException?: string
  /** Why an `inconclusive`, `device-offline`, `conversion-row-gone`, `composition-split`, `skipped` or `case-mistake` run ended there. */
  reason?: string
  /**
   * Whether an adb call of an `inconclusive` run timed out and `adb get-state` then answered `device`, so
   * it is not counted as device offline. That read can come after the device was already back.
   */
  deviceAnswered?: true
  /**
   * Whether an adb call of an `inconclusive` run timed out and the `adb get-state` after it was stopped or
   * skipped, so whether adb still reached the device is unknown and it is not counted as device offline.
   */
  deviceUnconfirmed?: true
  /** The keys the driver tapped in each step of the last attempt and the events the page recorded during it. */
  taps?: Array<{
    keys: string[]
    events: Array<{
      type: string
      key?: string
      inputType?: string
      data?: string
    }>
  }>
}

/**
 * Every `jar(context).run()` call in the current test file. `test.fails` counts any error, a timeout included, as
 * its expected failure, so the setup file `jarProject` adds fails the file for a `test.fails` run that never completed,
 * and counts each test by its last call in the job summary.
 */
export const driverRuns: DriverRun[] = []

// The test each run belongs to, the artifacts the call wrote, relative to the out directory, the step
// records of the attempt whose step failure the call threw, and the message of the fault the call threw,
// kept apart from the record so a run's shape stays the same. Two tests can share a name, in two
// `describe` blocks for instance.
type RunDetails = {
  task: object
  artifacts: Set<string>
  /** The call's artifact directory, relative to the out directory, once it claimed one. */
  directory?: string
  records?: StepRecord[]
  fault?: string
}
const runTasks = new WeakMap<DriverRun, RunDetails>()

// The id of each call a test made, in the order they were made. A runner's adapter names them in the
// test's own record, so a reader of `calls.jsonl` and `tests.jsonl` can tell which calls were made for
// which test without either file knowing the other's identities.
const taskCalls = new WeakMap<object, string[]>()

// For each test, a sentence per `jar(context)` chain it left open when it ended: never run, or run and
// not finished.
const openChains = new WeakMap<object, string[]>()

/**
 * Record that `task` ended with a chain left open, as `sentence`. `test.fails` takes the error an open
 * chain throws as its expected failure, so the setup file `jarProject` adds reads these to fail the
 * file instead.
 */
export function recordOpenChain(task: object, sentence: string): void {
  openChains.set(task, [...(openChains.get(task) ?? []), sentence])
}

/** The sentences `recordOpenChain` recorded for `task`. */
export function openChainSentences(task: object): string[] {
  return openChains.get(task) ?? []
}

/** The last `driverRuns` record of `task`, the Vitest test that made the call, which ended it. */
export function lastDriverRun(task: object): DriverRun | undefined {
  return driverRuns.findLast((run) => runTasks.get(run)?.task === task)
}

/** The artifacts every call of `task` wrote, relative to the out directory, sorted. */
export function testArtifacts(task: object): string[] {
  return [
    ...new Set(
      driverRuns.flatMap((run) => {
        const details = runTasks.get(run)
        return details?.task === task ? [...details.artifacts] : []
      }),
    ),
  ].sort()
}

/**
 * Claim `id` as a call of `task`, which the core does as the call starts, before any device work and so
 * before the driver has a record of its own. Every call a test made is one of the test's, also one that
 * ended before the driver reached its record, and only the call itself can say which test it was for.
 */
export function claimCall(task: object, id: string): void {
  taskCalls.set(task, [...(taskCalls.get(task) ?? []), id])
}

/** The ids of every call `task` made, in the order they were made. */
export function taskCallIds(task: object): string[] {
  return taskCalls.get(task) ?? []
}

/** The directory `run`'s artifacts go in, relative to the out directory, for a call that claimed one. */
export function callDirectory(run: DriverRun): string | undefined {
  return runTasks.get(run)?.directory
}

/** The artifacts `run` wrote, relative to the out directory, sorted. */
export function callArtifacts(run: DriverRun): string[] {
  return [...(runTasks.get(run)?.artifacts ?? [])].sort()
}

/** The step records of the last attempt of `run`, when a step of that attempt failed and the call threw that failure. */
export function failedStepRecords(run: DriverRun): StepRecord[] | undefined {
  return runTasks.get(run)?.records
}

/**
 * The message of the error `run`'s call threw, the fault it ended on, or the abort reason of a call its
 * test's timeout ended, from the moment the test's signal aborted, before the call's cleanup settles.
 * Absent for a call that returned before its test aborted. The test may catch it and fail on another
 * error.
 */
export function thrownFault(run: DriverRun): string | undefined {
  return runTasks.get(run)?.fault
}

/** Record the message of `error`, which the call `details` describes threw. */
function recordFault(details: RunDetails, error: unknown): void {
  details.fault = guardedErrorMessage(thrownValue(error))
}

/**
 * Record the reason `signal` aborts with as the fault of the call `details` describes, while `call` is
 * pending, also while it waits behind another call. A timeout can end the test's file before the call's
 * cleanup settles and `recordFault` replaces it with the message of the error the call threw.
 */
function recordAbort(
  details: RunDetails,
  signal: AbortSignal,
  call: Promise<unknown>,
): void {
  const onAbort = () => {
    details.fault ??= guardedErrorMessage(signal.reason)
  }
  if (signal.aborted) {
    onAbort()
    return
  }
  signal.addEventListener('abort', onAbort, {once: true})
  const stop = () => signal.removeEventListener('abort', onAbort)
  call.then(stop, stop)
}

/** Record `run` against `task`, with a sink for the artifacts the call writes. */
function track(run: DriverRun, task: object): RunDetails {
  const details: RunDetails = {task, artifacts: new Set()}
  driverRuns.push(run)
  runTasks.set(run, details)
  return details
}

/** Run `work` so each artifact written in it is listed for the call `details` describes. */
function collectInto<T>(details: RunDetails, out: string, work: () => T): T {
  return collectArtifacts((path) => {
    const written = relative(out, path)
    details.artifacts.add(written)
    // Every artifact of a call goes in the directory the call claimed, so the first one names it. Android
    // claims the directory before any work and sets this itself; on iOS the claim is the simulator
    // session's own, and this is where the call learns of it.
    details.directory ??= dirname(written)
  }, work)
}

// The last call, which can still be stopping after its test timed out.
let previousRun: Promise<void> = Promise.resolve()

/**
 * Open `url` in Chrome, which is stopped and started again for each test, picking the page by its exact
 * URL. Drive `steps` on Gboard and return a record of each and what the page holds after the last. With
 * `jarProject({device: 'ios'})`, drive compose steps with lowercase letters and a Space commit or a
 * required Japanese candidate in Mobile Safari through Appium, in one attempt.
 *
 * `context` is the test whose `jar(context)` chain calls it, on `device`. The skip, the timeout, the artifact
 * names and the `driverRuns` record all belong to that test, also in a concurrent test. Calls still drive
 * the device one at a time, in the order they were made, and a call's wait for the calls before it counts
 * against its own test's timeout. `providedMap` is the key map `thumbjar prepare` read, if any.
 *
 * Before it touches the device it checks every step's shape. A step that is not a `Step` is a mistake in
 * the case, so the call rejects with an error naming each malformed step, its position, its type and why.
 * It then checks that the backend can drive every well-formed step on `keyboard`, and when it cannot, it
 * skips the test with a note in the same shape, so a case never runs halfway. A call made after its test
 * timed out or was cancelled is recorded `aborted` against that test and rejects with the signal's reason,
 * before it checks the steps or touches the device.
 *
 * A step that throws is a driver fault. After it, the page's text, selection and focus are read into the
 * step's record, on a clock of their own once the attempt stopped. A fault that came before the attempt
 * sent any input is retried once, only after the old Chrome stopped and only into a Chrome whose pid is
 * new. A classified digit or symbol mistap is also retried once through that restart path, and a second
 * mistap ends `inconclusive` with its message. Any other fault after input, a restart that cannot show a
 * fresh Chrome, and an adb call that means adb lost the device are never retried, and the call's
 * `driverRuns` record says `inconclusive` or `device-offline` and why. When a step of the last attempt
 * threw, the call rejects with a new `Error` whose message is the step's error message followed by a
 * line per step of that attempt: its position, type, status, reason and `textAfter`. Its `cause` is the
 * value the step threw. Any other failure rejects with its error unchanged. Each call writes its artifacts
 * to a directory of its own, `<outDir>/<project>/<test name>/<n>/`, numbered from 1.
 *
 * `turn` is the device's turn beyond this process, which `openJar` takes from the server `thumbjar run`
 * serves so the workers of one command type one at a time. It is taken once the call is recorded and its
 * steps are known to be drivable, so a test skipped for an unsupported case and a call recorded against a
 * test that already ended neither wait for the device nor hold it. Without one a call waits only for the
 * calls of its own process.
 */
export async function driveSteps(
  context: DeviceTest,
  device: 'android' | 'ios',
  resolved: ResolvedRunOptions,
  providedMap: KeyMap | undefined,
  turn: Turn = (work) => work(),
): Promise<Run> {
  if (device === 'ios') {
    const [{simulatorUnsupportedNote, runOnSimulator}, {iosKeyboard}] =
      await Promise.all([import('./ios/typing.ts'), import('./ios/key-map.ts')])
    context.signal.throwIfAborted()
    assertStepsWellFormed(resolved.steps)
    const {tag, layout} = iosKeyboard(resolved.keyboard)
    const keyMap =
      providedMap?.keyboard === tag && providedMap.layout === layout
        ? providedMap
        : undefined
    const note = simulatorUnsupportedNote(
      resolved,
      keyMap !== undefined,
      keyMap,
    )
    if (note) {
      context.skip(note)
    }
    const run: DriverRun = {
      test: context.task.name,
      fails: Boolean(context.task.fails),
      state: 'driving',
    }
    const details = track(run, context.task)
    context.onCall?.(run)
    const pending = previousRun.then(async () => {
      try {
        context.signal.throwIfAborted()
        const result = await turn(() =>
          collectInto(details, resolved.out, () =>
            runOnSimulator(
              context,
              resolved,
              (taps, records) => {
                run.taps = taps
                if (records.some((record) => record.status !== 'done')) {
                  details.records = records
                }
              },
              // Recorded the moment the step failed, so an abort during the failure's diagnostics and
              // cleanup cannot turn it into one, as on Android. An abort before the failure still wins.
              (thrownInPage) => {
                if (run.state === 'driving' && !context.signal.aborted) {
                  run.state = 'page-exception'
                  run.pageException = GUARDED_INSPECTION.message(thrownInPage)
                }
              },
              keyMap,
            ),
          ),
        )
        run.state = 'complete'
        return result
      } catch (error) {
        if (run.state !== 'page-exception') {
          run.state = context.signal.aborted
            ? 'aborted'
            : // The step's own error, which the run's error carries as its cause with every step's record.
              isInstance(
                  GUARDED_INSPECTION.guard(
                    () => (error instanceof Error ? error.cause : undefined),
                    undefined,
                  ),
                  CaretCaseError,
                )
              ? 'case-mistake'
              : run.taps?.some((step) => step.keys.length > 0)
                ? 'inconclusive'
                : 'faulted'
          run.reason = GUARDED_INSPECTION.describe(error)
        }
        recordFault(details, error)
        throw error
      }
    })
    recordAbort(details, context.signal, pending)
    previousRun = pending.then(
      () => {},
      () => {},
    )
    return await pending
  }
  if (context.signal.aborted) {
    // Its test already ended, so it may not skip it, and the device may belong to the next test.
    const run: DriverRun = {
      test: context.task.name,
      fails: Boolean(context.task.fails),
      state: 'aborted',
    }
    const details = track(run, context.task)
    context.onCall?.(run)
    try {
      context.signal.throwIfAborted()
    } catch (error) {
      recordFault(details, error)
      throw error
    }
  }
  assertStepsWellFormed(resolved.steps)
  const keyboard = resolved.keyboard
  const layout =
    resolved.layout ?? (composes(keyboard) ? 'romaji-qwerty' : 'default')
  const keyMap =
    providedMap?.keyboard === keyboard && providedMap?.layout === layout
      ? {...providedMap}
      : resolved.steps.some(
            (step) => step.type === 'type' && /[^a-zA-Z ]/u.test(step.text),
          )
        ? {keyboard, layout, pages: []}
        : undefined
  const note = unsupportedNote(
    resolved.steps,
    resolved.keyboard,
    keyMap !== undefined,
  )
  if (note !== undefined) {
    context.skip(note)
  }
  // Each attempt keeps its own failure, so a step failure of an earlier attempt never describes a later
  // one. A retry that refuses its restarted Chrome ends the call on the first attempt's fault, so the
  // records are the latest attempt's that threw the error the call throws, never merely the latest.
  const attempts: {
    thrown?: {error: unknown}
    failure?: {error: unknown; records: StepRecord[]}
  }[] = []
  let call: DriverRun | undefined
  try {
    // A value a step throws and the signal's reason end up in its records and its error, never a
    // conversion error.
    return await drive(
      resolved.keyboard,
      resolved.out,
      resolved.serial,
      {
        name: context.task.name,
        fails: Boolean(context.task.fails),
        signal: context.signal,
        task: context.task,
        ...(context.onCall === undefined ? {} : {onCall: context.onCall}),
      },
      (run) => (name, connect, hooks) => {
        call = run
        const attempt: (typeof attempts)[number] = {}
        attempts.push(attempt)
        delete run.taps
        const signal = currentSignal()
        return runInChrome(
          name,
          resolved,
          connect,
          (error, records) => {
            attempt.failure = {error, records}
          },
          hooks,
          (taps) => {
            if (!signal?.aborted) {
              run.taps = taps
            }
          },
          keyMap,
        ).catch((error: unknown) => {
          attempt.thrown = {error}
          throw error
        })
      },
      turn,
    )
  } catch (error) {
    // Guarded, as the call's own work is: a thrown value whose `instanceof` throws is no keyless character.
    const keyless = GUARDED_INSPECTION.guard(
      () => (error instanceof KeylessCharacterError ? error : undefined),
      undefined,
    )
    // The call's own state decides, so a page exception the read after the missing key raised, which the
    // call records over the skip, fails the test instead of hiding an editor failure as a skip.
    if (keyless !== undefined && call?.state === 'skipped') {
      // Gboard knows a character has no key only once its search of the rich-symbol pages ended, so this
      // skip comes after the device work the pre-device check could not do, with the same note.
      const note =
        unsupportedNote(resolved.steps, resolved.keyboard, true, {
          types: (character) => character !== keyless.character,
          searched: keyless.searched,
        }) ?? keyless.message
      // The call's line carries the note its test skipped with, so `calls.jsonl` and the test agree on
      // why nothing was driven rather than quoting the search's own error beside the test's note.
      call.reason = note
      context.skip(note)
    }
    // `Object.is`, so a step that threw `NaN` is recognised.
    const failure = attempts.findLast(
      (attempt) =>
        attempt.thrown !== undefined && Object.is(attempt.thrown.error, error),
    )?.failure
    if (failure === undefined || !Object.is(failure.error, error)) {
      throw thrownValue(error)
    }
    const details = call === undefined ? undefined : runTasks.get(call)
    if (details !== undefined) {
      details.records = failure.records
    }
    throw withStepRecords(thrownValue(error), failure.records)
  }
}

/**
 * Record the call in `driverRuns` against `test`, run `attempt` under the time bounds once every earlier
 * call settled, retry it once after a driver fault, and stop Chrome after it. Every thrown value and abort
 * reason of the call is read through `GUARDED_INSPECTION`. Each attempt receives its `AttemptHooks`
 * and retries only the way `strictRetry` allows.
 */
async function drive<T>(
  keyboard: ResolvedRunOptions['keyboard'],
  out: string,
  serial: string | undefined,
  test: {
    name: string
    fails: boolean
    signal: AbortSignal
    task: DeviceTest['task']
    onCall?: DeviceTest['onCall']
  },
  attempt: (run: DriverRun) => Attempt<T>,
  turn: Turn,
): Promise<T> {
  const run: DriverRun = {
    test: test.name,
    fails: test.fails,
    state: 'driving',
  }
  const details = track(run, test.task)
  // Before the artifact claim, which can throw: every call the driver tracked is one its caller knows
  // of, so the line written for a call that failed here carries the id the driver gave it.
  test.onCall?.(run)
  const name = claimArtifactName(out, test.task, keyboard)
  details.directory = dirname(name)
  // Chained before the first await, so a call made while another is waiting still waits for it. The
  // callback runs in the context that queued the call, a step's getter of a `jar(context).run()` call for
  // instance, so it sets the call's own inspection and leaves any strict scope before it starts.
  const running = previousRun
    .then(() =>
      // The call is recorded and its artifact directory claimed above, so a call that never gets its turn
      // is still this test's call, with the outcome a test that ended first leaves it.
      turn(() =>
        collectInto(details, out, () =>
          // Every adb call of this one, its cleanup included, talks to the device the session named.
          runOnSerial(serial, () =>
            runNotStrict(() =>
              runInspecting(GUARDED_INSPECTION, () =>
                driveAfterPrevious(
                  GUARDED_INSPECTION,
                  run,
                  name,
                  out,
                  test.signal,
                  attempt(run),
                ),
              ),
            ),
          ),
        ),
      ),
    )
    .catch((error: unknown) => {
      recordFault(details, error)
      throw error
    })
  recordAbort(details, test.signal, running)
  previousRun = running.then(
    () => {},
    () => {},
  )
  return await running
}

type Attempt<T> = (
  name: string,
  connect: () => Promise<Device>,
  hooks?: AttemptHooks,
) => Promise<T>

async function driveAfterPrevious<T>(
  inspection: Inspection,
  run: DriverRun,
  name: string,
  out: string,
  testSignal: AbortSignal,
  attempt: Attempt<T>,
): Promise<T> {
  try {
    assertNoUnstoppedProcess()
  } catch (error) {
    run.state = 'faulted'
    throw error
  }
  const settle = (
    state: Exclude<DriverRun['state'], 'driving' | 'aborted'>,
  ) => {
    if (run.state === 'driving') {
      run.state = testSignal.aborted ? 'aborted' : state
    }
  }
  let recorded = false
  // The outcome a strict call ends on when the test times out while it still decides whether to retry a
  // failed attempt, from that attempt's fault. A mistap keeps it through the restart. Other work for
  // the retry itself ends `aborted`.
  let pending: TerminalOutcome | undefined
  // A strict call's outcome, recorded once the moment the attempt that ends the call failed, before any
  // diagnostic. A diagnostic can then only add to it: a completed state read may turn `inconclusive` or
  // `faulted` into `device-offline` and add its markers, so no diagnostic's time can turn the outcome into
  // an abort.
  const record = (outcome: TerminalOutcome) => {
    if (!recorded) {
      if (run.state !== 'driving') {
        return
      }
      recorded = true
      pending = undefined
      run.state = outcome.state
    } else if (
      (run.state === 'inconclusive' || run.state === 'faulted') &&
      outcome.state === 'device-offline'
    ) {
      run.state = 'device-offline'
    } else if (
      (run.state === 'inconclusive' ||
        run.state === 'faulted' ||
        run.state === 'device-offline' ||
        run.state === 'skipped' ||
        run.state === 'conversion-row-gone' ||
        run.state === 'composition-split' ||
        run.state === 'case-mistake') &&
      outcome.state === 'page-exception'
    ) {
      run.state = 'page-exception'
      delete run.reason
      delete run.deviceAnswered
      delete run.deviceUnconfirmed
    } else if (run.state !== outcome.state) {
      return
    }
    if (outcome.reason !== undefined) {
      run.reason = outcome.reason
    }
    if (outcome.pageException !== undefined) {
      run.pageException = outcome.pageException
    }
    if (outcome.deviceAnswered) {
      run.deviceAnswered = true
    }
    if (outcome.deviceUnconfirmed) {
      run.deviceUnconfirmed = true
    }
    if (outcome.reason !== undefined) {
      console.warn(`${run.test}: ${outcome.reason}`)
    }
  }
  const pend = (outcome: TerminalOutcome | undefined) => {
    pending = recorded ? undefined : outcome
  }
  const settleAbort = () => {
    if (pending !== undefined) {
      record(pending)
    } else if (run.state === 'driving') {
      run.state = 'aborted'
    }
  }
  // A failure the strict call already began to classify settles on that classification, even when reading
  // the thrown value aborts the test's signal.
  let classifying = false
  let abortedWhileClassifying = false
  const classify = (decide: () => void) => {
    classifying = true
    try {
      decide()
    } finally {
      classifying = false
      if (abortedWhileClassifying) {
        abortedWhileClassifying = false
        settleAbort()
      }
    }
  }
  if (testSignal.aborted) {
    run.state = 'aborted'
  } else {
    testSignal.addEventListener(
      'abort',
      () => {
        if (classifying) {
          abortedWhileClassifying = true
        } else {
          settleAbort()
        }
      },
      {once: true},
    )
  }
  // A value that cannot be inspected is no page exception, so it is retried as a driver fault.
  const pageException = (error: unknown) =>
    inspection.guard(
      () => (error instanceof PageExceptionError ? error : undefined),
      undefined,
    )
  // A test that times out aborts its signal, which stops every device call of this run.
  return await runAbortable(testSignal, async () => {
    let result: T
    try {
      result = await strictRetry(
        name,
        out,
        inspection,
        attempt,
        pageException,
        record,
        pend,
        classify,
        () => {
          run.mistapRetries = (run.mistapRetries ?? 0) + 1
        },
      )
    } catch (error) {
      const thrownInPage = pageException(error)
      if (recorded) {
        // The strict call recorded its outcome when the attempt failed.
      } else if (thrownInPage) {
        settle('page-exception')
        run.pageException = inspection.message(thrownInPage)
      } else {
        settle('faulted')
      }
      await cleanUpChrome().catch((cleanupError: unknown) =>
        phase(`cleanup failed: ${inspection.describe(cleanupError)}`),
      )
      throw error
    }
    try {
      await cleanUpChrome()
      assertNoUnstoppedProcess()
    } catch (error) {
      settle('faulted')
      throw error
    }
    settle('complete')
    return result
  })
}

/**
 * How a `jar(context).run()` call ended when an attempt failed and the call will not retry it, and what the
 * diagnostics after it found.
 */
type TerminalOutcome = {
  state:
    | 'inconclusive'
    | 'device-offline'
    | 'faulted'
    | 'page-exception'
    | 'conversion-row-gone'
    | 'composition-split'
    | 'skipped'
    | 'case-mistake'
  reason?: string
  pageException?: string
  deviceAnswered?: boolean
  deviceUnconfirmed?: boolean
}

/**
 * the retry of `jar(context).run()`. A classified mistap is retried once even after input, and a second ends
 * `inconclusive` with its message. Any other fault after the attempt sent input is `inconclusive`, and a
 * failed adb call that means adb lost the device is `device-offline`, and neither is retried. Any other
 * fault is retried once, only after the old Chrome stopped and only into a Chrome whose pid is new, and
 * a restart or a check that cannot show that ends the call `inconclusive`, or `device-offline` when adb
 * lost the device.
 *
 * The moment an attempt fails, before its failure dump, `classify` runs `terminalOutcome`, which reads the
 * fault once and decides from it alone whether the call ends there, and if so passes the outcome to
 * `record`. A `DeviceLost` a helper threw was already read when the helper recognised it, so it is never
 * read again. An exception escaping that classification ends the call, `inconclusive` after input and
 * `faulted` before it. A fault whose guarded read cannot convert it counts as unreadable, and before input
 * keeps the retry policy above. Only then do the diagnostics run: the failure dump, the call's one `adb get-state` and the read of the page into the failed step's record,
 * each under a bound of its own. A state read can only add to the recorded outcome. A first attempt's fault
 * before input that the call may retry records nothing, but until the retry's restart begins `pend` holds
 * the outcome a test timeout ends it on, the one it would end on if that fault were final: `inconclusive`
 * and unconfirmed for a timeout, whose retry also waits for the state read, and `faulted` for any other
 * fault. A first classified mistap pends `inconclusive` with its message until the second attempt
 * begins. The call always rejects with the attempt's own fault.
 */
async function strictRetry<T>(
  name: string,
  out: string,
  inspection: Inspection,
  attempt: Attempt<T>,
  pageException: (error: unknown) => PageExceptionError | undefined,
  record: (outcome: TerminalOutcome) => void,
  pend: (outcome: TerminalOutcome | undefined) => void,
  classify: (decide: () => void) => void,
  onMistapRetry: () => void,
): Promise<T> {
  let previousChrome: string[] | undefined
  const state = oneDeviceStateRead()
  const run = async (number: 1 | 2) => {
    const hooks: AttemptHooks = {inputSent: false}
    if (previousChrome !== undefined) {
      hooks.previousChrome = previousChrome
    }
    let ended: TerminalOutcome | undefined
    let undecided: string | undefined
    let lost: AdbLoss | undefined
    try {
      return await timedAttempt(
        number === 1 ? name : `${name}-retry`,
        out,
        inspection,
        hooks,
        // Only the attempt's own work and the restart run strict. The failure dump and the other diagnostics
        // run once the outcome is recorded, and can only add to it.
        (attemptName, connect) =>
          runStrict(() => attempt(attemptName, connect, hooks)),
        (fault) =>
          classify(() => {
            try {
              const classified = terminalOutcome(
                fault,
                hooks,
                number,
                inspection,
                pageException,
              )
              ended = classified.ended
              lost = classified.lost
            } catch {
              // Only a hostile thrown value gets here, and it must not reopen a retry after input.
              lost = undefined
              ended = hooks.inputSent ? afterInput() : {state: 'faulted'}
            }
            if (ended !== undefined) {
              record(ended)
            } else if (isInstance(fault, MistapError)) {
              undecided = inspection.message(fault)
              pend({state: 'inconclusive', reason: undecided})
            } else if (lost === 'timeout') {
              undecided = `the test timed out while the driver decided whether to retry a timeout before any input: ${inspection.describe(fault)}`
              pend({
                state: 'inconclusive',
                reason: undecided,
                deviceUnconfirmed: true,
              })
            } else {
              pend({state: 'faulted'})
            }
          }),
      )
    } catch (fault) {
      if (ended?.state !== 'page-exception' && lost === 'timeout') {
        const answer = await state({})
        if (answer !== undefined && answer !== 'device') {
          ended = offlineByState(answer)
          record(ended)
        } else if (ended?.state === 'inconclusive') {
          ended =
            answer === 'device'
              ? {...ended, deviceAnswered: true}
              : {...ended, deviceUnconfirmed: true}
          record(ended)
        } else if (undecided !== undefined && answer === 'device') {
          pend({state: 'inconclusive', reason: undecided, deviceAnswered: true})
        }
      }
      const readException = await readAfterFault(hooks, pageException)
      if (readException !== undefined) {
        // The page's exception is the code under test's own, so the read of the page ends the call on it
        // exactly as the same exception at a step boundary does, and no retry can hide it.
        ended = pageExceptionOutcome(readException, inspection)
        record(ended)
      }
      // A test that timed out before the retry began recorded the outcome `pend` held, if any, or the abort.
      throw ended === undefined && !currentSignal()?.aborted
        ? fault
        : new EndedCall(fault)
    }
  }
  try {
    return await run(1)
  } catch (thrown) {
    if (isInstance(thrown, EndedCall)) {
      throw thrown.fault
    }
    const fault = thrown
    if (isInstance(fault, MistapError)) {
      onMistapRetry()
    } else {
      pend(undefined)
    }
    phase(`RETRY ${name}: ${inspection.describe(fault)}`)
    console.warn(
      `Driver fault in ${name}, restarting Chrome and typing again: ${inspection.describe(fault)}`,
    )
    try {
      previousChrome = await withDeadline(
        'restarting Chrome',
        FRESH_RESTART_SECONDS,
        () => runStrict(stopChromeForRetry),
      )
    } catch (restartError) {
      throwIfUnstopped(restartError)
      if (isInstance(restartError, DeviceLost)) {
        record(offlineByAdb(restartError.adbError))
        throw fault
      }
      const lost = lostDevice(restartError)
      if (lost !== undefined && lost !== 'timeout') {
        record(offlineByAdb(lost.adbError))
        throw fault
      }
      if (isInstance(fault, MistapError) && currentSignal()?.aborted) {
        throw fault
      }
      const ended: TerminalOutcome = {
        state: 'inconclusive',
        reason: `the restart before the retry did not show a fresh Chrome: ${
          isInstance(restartError, ChromeNotRestarted)
            ? restartError.message
            : inspection.describe(restartError)
        }`,
      }
      record(ended)
      if (lost === 'timeout') {
        const answer = await state({})
        record(
          answer === undefined
            ? {...ended, deviceUnconfirmed: true}
            : answer === 'device'
              ? {...ended, deviceAnswered: true}
              : offlineByState(answer),
        )
      }
      throw fault
    }
    pend(undefined)
    try {
      return await run(2)
    } catch (retryThrown) {
      const retryFault = isInstance(retryThrown, EndedCall)
        ? retryThrown.fault
        : retryThrown
      // The retry never typed, so the fault the call ends on is the first attempt's.
      throw isInstance(retryFault, ChromeNotRestarted) ? fault : retryFault
    }
  }
}

/**
 * The outcome an attempt that failed with `fault` ends the call on, decided from the fault alone, with no
 * device call, or no `ended` when the call may still retry it: a classified mistap or a fault before
 * input on the first attempt, which a timeout leaves to the state read. adb's own error for a lost
 * device is `device-offline` here, since adb itself said so. `lost` is how adb may have lost the device,
 * read once for the whole failure.
 */
function terminalOutcome(
  fault: unknown,
  hooks: AttemptHooks,
  number: 1 | 2,
  inspection: Inspection,
  pageException: (error: unknown) => PageExceptionError | undefined,
): {ended: TerminalOutcome | undefined; lost: AdbLoss | undefined} {
  const thrownInPage = pageException(fault)
  if (thrownInPage !== undefined) {
    return {
      ended: pageExceptionOutcome(thrownInPage, inspection),
      lost: undefined,
    }
  }
  if (isInstance(fault, DeviceLost)) {
    return {ended: offlineByAdb(fault.adbError), lost: undefined}
  }
  const lost = lostDevice(fault)
  if (lost !== undefined && lost !== 'timeout') {
    return {ended: offlineByAdb(lost.adbError), lost}
  }
  if (isInstance(fault, ChromeNotRestarted)) {
    return {
      ended: {
        state: 'inconclusive',
        reason: `the restart before the retry did not show a fresh Chrome: ${inspection.message(fault)}`,
      },
      lost,
    }
  }
  if (isInstance(fault, MistapError)) {
    return {
      ended:
        number === 1 && unstoppedProcesses().length === 0
          ? undefined
          : {state: 'inconclusive', reason: inspection.message(fault)},
      lost,
    }
  }
  if (isInstance(fault, KeylessCharacterError)) {
    // The search is over, so no retry can find the key. `driveSteps` skips the test on this.
    return {ended: {state: 'skipped', reason: inspection.message(fault)}, lost}
  }
  if (isInstance(fault, CompositionSplitError)) {
    return {
      ended: {state: 'composition-split', reason: inspection.message(fault)},
      lost,
    }
  }
  if (isInstance(fault, ConversionRowGoneError)) {
    return {
      ended: {state: 'conversion-row-gone', reason: inspection.message(fault)},
      lost,
    }
  }
  if (isInstance(fault, CaretCaseError)) {
    // A mistake in the case, which every retry would find again, before or after earlier input.
    return {
      ended: {state: 'case-mistake', reason: inspection.message(fault)},
      lost,
    }
  }
  if (
    isInstance(fault, StaleKeyMapError) ||
    isInstance(fault, KeyUnavailableError)
  ) {
    return {
      ended: {
        state:
          hooks.inputSent || isInstance(fault, StaleKeyMapError)
            ? 'inconclusive'
            : 'faulted',
        reason: inspection.message(fault),
      },
      lost,
    }
  }
  if (hooks.inputSent) {
    return {ended: afterInput(), lost}
  }
  if (number === 2 || unstoppedProcesses().length > 0) {
    return {ended: {state: 'faulted'}, lost}
  }
  return {ended: undefined, lost}
}

function pageExceptionOutcome(
  thrownInPage: PageExceptionError,
  inspection: Inspection,
): TerminalOutcome {
  return {
    state: 'page-exception',
    pageException: inspection.message(thrownInPage),
  }
}

/** An unclassified fault after input cannot safely be retried. */
function afterInput(): TerminalOutcome {
  return {
    state: 'inconclusive',
    reason: 'the driver faulted after it sent input, so it was not retried',
  }
}

/** A call adb's own error for a lost device ended, quoting that error. */
function offlineByAdb(adbError: string): TerminalOutcome {
  return {
    state: 'device-offline',
    reason: `adb lost the device, so it was not retried: ${adbError}`,
  }
}

/** A call whose timeout the completed `adb get-state` read answered with something other than `device`. */
function offlineByState(answer: string): TerminalOutcome {
  return {
    state: 'device-offline',
    reason: `adb lost the device (adb get-state: ${answer}), so it was not retried`,
  }
}

/** How `fault` failed when adb may have lost the device, for a pid read the retry's check threw as well. */
function lostDevice(fault: unknown): AdbLoss | undefined {
  return isInstance(fault, ChromeNotRestarted)
    ? currentInspection().guard(() => fault.lost, undefined)
    : adbLostDevice(fault)
}

/** Carries the fault of an attempt whose outcome already ended the call, so it is not retried. */
class EndedCall {
  readonly fault: unknown
  constructor(fault: unknown) {
    this.fault = fault
  }
}

/**
 * The read of the page after a failed attempt, which never replaces the attempt's fault. Returns the
 * exception the page threw during the read, the only error of it that is not a diagnostic.
 */
async function readAfterFault(
  hooks: AttemptHooks,
  pageException: (error: unknown) => PageExceptionError | undefined,
): Promise<PageExceptionError | undefined> {
  const read = hooks.readAfterFault
  if (read === undefined) {
    return undefined
  }
  if (currentSignal()?.aborted || unstoppedProcesses().length > 0) {
    // A read would touch the device after the test's timeout, or next to a process that outlived SIGKILL.
    phase(
      'page not read after the fault: the test timed out or a process outlived SIGKILL',
    )
    return undefined
  }
  return await withDeadline(
    'reading the page after the fault',
    FAULT_READ_SECONDS,
    read,
  ).then(
    () => undefined,
    (readError: unknown) => {
      phase(`page unreadable after the fault: ${describeError(readError)}`)
      return pageException(readError)
    },
  )
}

/**
 * The call's one `adb get-state`, under its own bound, so no deadline of the attempt or the restart stops
 * it. Each failure passes a fresh `failure` token, never its thrown value, which a later failure can throw
 * again. The answer describes only the failure it was read for: a later failure of the same call gets
 * `undefined`, an unconfirmed device, never an earlier `device`.
 */
function oneDeviceStateRead(): (
  failure: object,
) => Promise<string | undefined> {
  let read: {failure: object; answer: Promise<string | undefined>} | undefined
  return (failure) => {
    read ??= {failure, answer: deviceState()}
    return read.failure === failure ? read.answer : Promise.resolve(undefined)
  }
}

function deviceState(): Promise<string | undefined> {
  return withDeadline(
    'adb get-state',
    DEVICE_STATE_READ_SECONDS,
    readDeviceState,
  ).catch((readError: unknown) => {
    throwIfUnstopped(readError)
    phase(`adb get-state stopped: ${describeError(readError)}`)
    return undefined
  })
}

/** Rethrow `error` when it, or any process before it, outlived SIGKILL. */
function throwIfUnstopped(error: unknown): void {
  if (isInstance(error, ProcessNotStoppedError)) {
    throw error
  }
  assertNoUnstoppedProcess()
}

/**
 * One attempt, cut off after `ATTEMPT_SECONDS` so a hung device call becomes a driver fault. A failed
 * attempt's screen dump and the uiautomator2 servers it started are stopped before it returns, so none of
 * its device calls overlap the retry.
 */
async function timedAttempt<T>(
  name: string,
  out: string,
  inspection: Inspection,
  hooks: AttemptHooks,
  attempt: Attempt<T>,
  onFailure: (fault: unknown) => void,
): Promise<T> {
  assertNoUnstoppedProcess()
  resetPhaseClock()
  const stopWatchdog = watchdog(WATCHDOG_SECONDS)
  // Each attempt gets its own uiautomator2 server.
  const devices: Device[] = []
  const connect = async () => {
    const device = await Device.connect()
    devices.push(device)
    return device
  }
  phase(`start ${name}`)
  hooks.beforeRecovery = (error) => {
    delete hooks.beforeRecovery
    onFailure(error)
  }
  try {
    return await withDeadline(`attempt ${name}`, ATTEMPT_SECONDS, () =>
      attempt(name, connect),
    )
  } catch (error) {
    hooks.beforeRecovery?.(error)
    await withDeadline('failure dump', FAILURE_DUMP_SECONDS, () =>
      dumpFailure(name, connect, out),
    ).catch((dumpError: unknown) =>
      phase(`failure dump stopped: ${inspection.describe(dumpError)}`),
    )
    throw error
  } finally {
    stopWatchdog()
    await withDeadline(
      'stopping uiautomator2',
      SERVER_CLOSE_SECONDS,
      async () => {
        for (const device of devices) {
          await device.close().catch(() => {})
        }
      },
    ).catch((closeError: unknown) =>
      phase(`stopping uiautomator2 failed: ${inspection.describe(closeError)}`),
    )
  }
}

/**
 * Stop Chrome. It runs under a signal of its own, so it also runs after the test's timeout aborted the
 * attempt.
 */
function cleanUpChrome(): Promise<void> {
  return runAbortable(new AbortController().signal, () =>
    withDeadline('cleanup', CLEANUP_SECONDS, closeChrome),
  )
}

/**
 * Claim the directory of one call of `task`, `<project>/<test name>/<n>` under `out`, with `n` the first number
 * from 1 that no call took yet, and answer the stem of the call's files in it, relative to `out`. The directory is
 * made without `recursive`, so two calls never get the same one, also across test files and projects that write to
 * the same `out` at once. A project without a name is named after `keyboard`. A slash or backslash in
 * the name, or a name of dots only, becomes `-`.
 */
export function claimArtifactName(
  out: string,
  task: DeviceTest['task'],
  keyboard: string,
): string {
  const test = slug(task.name) || 'test'
  // One path segment, so a project name never reaches outside `out`.
  const project = (task.file?.projectName || keyboard)
    .replace(/[/\\]/g, '-')
    .replace(/^\.+$/, '-')
  const parent = join(project, test)
  mkdirSync(join(out, parent), {recursive: true})
  for (let number = 1; ; number++) {
    const directory = join(parent, String(number))
    try {
      mkdirSync(join(out, directory))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        continue
      }
      throw error
    }
    return join(directory, test)
  }
}

export function slug(testName: string): string {
  return testName
    .replace(/^Scenario: /, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}
