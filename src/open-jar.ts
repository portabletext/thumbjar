// The core: a chain of steps driven on the device `thumbjar run` prepared, with no test runner anywhere
// in its module graph. `thumbjar run` writes the device it prepared to a session file and names it in
// `THUMBJAR_SESSION`; this reads that file, so what a chain types on is decided by the command that
// started the process, not by a runner's configuration.
//
// A runner's adapter wraps this one. `thumbjar/vitest`'s `jar(context)` passes the test's signal and the
// runner's own test object through `driveChain`, and turns {@link UnsupportedStepsError} into a skip.

import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {createChain, type ChainState, type Jar} from './chain.ts'
import {guardedErrorMessage} from './device/util.ts'
import {
  callArtifacts,
  callDirectory,
  claimCall,
  driveSteps,
  failedStepRecords,
  thrownFault,
  type DriverRun,
} from './driver.ts'
import {readKeyMap, type KeyMap} from './key-map.ts'
import {resolveKeyboard} from './keyboard.ts'
import {
  appendCall,
  isCompositionFailure,
  RECORD_VERSION,
  type CallRecord,
} from './records.ts'
import {readSession, type Session} from './session.ts'
import {MalformedStepsError} from './step-shape.ts'
import type {ResolvedRunOptions, Run, Step} from './steps.ts'
import {takeTurn} from './turn.ts'

/**
 * A step the keyboard cannot drive, which `run()` rejects with. `note` names each step it cannot drive, its
 * position, its type and why. A runner's adapter skips the test with it. The check runs before any device
 * work, except for an Android `.type` character Gboard has no key for, which its key search finds only on
 * the device, after earlier steps may have run.
 *
 * @public
 */
export class UnsupportedStepsError extends Error {
  /** The note, which says what cannot be driven and why. */
  readonly note: string

  constructor(note: string) {
    super(note)
    this.name = 'UnsupportedStepsError'
    this.note = note
  }
}

/**
 * What `openJar` takes from the runner around it, which knows what the core cannot.
 *
 * @public
 */
export type OpenJarOptions = {
  /**
   * The test's signal, which aborts the device work in flight when the test times out or is cancelled.
   * Without it a call runs to its own bounds.
   */
  signal?: AbortSignal
  /** The test's name, which names the call's artifact directory. Defaults to `jar`. */
  name?: string
}

// The key map the driver types from, read once per session. A driver that finds the map stale empties the
// copy in the out directory, and the calls after it are to see the map the preparation walked, as they did
// when a runner injected it once for the whole worker, not that emptied copy. The session's id is what
// says which preparation walked it: a later `thumbjar run` writing its session and its map to the same
// paths is a different device, and this process reads them again.
let preparedMap: {session: string; map: KeyMap | undefined} | undefined

const STARTED_BY_RUN =
  'Start the command with `thumbjar run`, which prepares the device and names its session in THUMBJAR_SESSION.'

/**
 * Start a chain of steps on the device `thumbjar run` prepared. End it with `.run()`, which drives the
 * chain's steps once and returns what the page recorded.
 *
 * The device, keyboard, page and key map come from the session file `THUMBJAR_SESSION` names. Without it,
 * or with a session file this thumbjar cannot read, `.run()` rejects saying to start the command with
 * `thumbjar run`. A step that is not a `Step` is a mistake in the case, so `.run()` rejects with an error
 * naming each malformed step by its position and type. A well-formed step the keyboard cannot drive
 * rejects with an {@link UnsupportedStepsError} instead. Both come before any device work, except for an
 * Android `.type` character Gboard has no key for, which rejects with an {@link UnsupportedStepsError}
 * once its key search on the device ends, after earlier steps may have run.
 *
 * One device drives one call at a time. Calls in this process queue in the order they were made, and the
 * processes of one command take turns through the server `thumbjar run` serves while the command runs, so
 * several test workers never type at once.
 *
 * @example
 * ```ts
 * import {openJar} from 'thumbjar'
 *
 * const run = await openJar().page('load', 'x').thumb.keys('kyou').pick('今日').enter().run()
 * ```
 *
 * @public
 */
export function openJar(options: OpenJarOptions = {}): Jar {
  return driveChain(options).chain
}

/**
 * The chain {@link openJar} returns, with the state a runner's adapter reads when the test ends and the
 * runner's own test object in place of the one a chain opened without a runner gets.
 *
 * Not exported from the package: `task` is the runner's identity for the test, which the driver reads a
 * call back by, `ended` is the runner's chance to end the test on the error the call rejected with, and
 * `reported` says the caller reports a run nobody awaited, as `jar(context)` does by failing its test.
 * None is a consumer's to pass. The Vitest adapter calls this.
 *
 * `ended` runs inside the chain's own `.run()`, before the promise the caller holds settles, so a chain
 * that ends a test as skipped is still a chain that ran and was awaited.
 */
export function driveChain(options: {
  signal?: AbortSignal
  name?: string
  task?: object
  ended?: (error: unknown) => never
  reported?: boolean
  /**
   * Handed the record of this chain's call when the call settles, with the driver's own record of the call
   * where it made one, before the promise the caller holds settles and before `ended`. The Vitest adapter
   * reads it to tell whether the call ended on the page exception a test expects. A flush or the exit
   * backstop does not call it. A call that settles after its line was flushed still reaches it, with a
   * record built then, which can differ from the line already written; the adapter's snapshot, frozen when
   * the test ends, keeps such a late call from changing what the test's expectation decided.
   */
  settled?: (record: CallRecord, run: DriverRun | undefined) => void
}): {chain: Jar; state: ChainState} {
  const signal = options.signal ?? new AbortController().signal
  // The driver reads a call back by this object's identity, so the runner's own test object is passed
  // through unchanged where there is one, and a chain opened without a runner gets one of its own.
  const task = (options.task ?? {name: options.name ?? 'jar'}) as Parameters<
    typeof driveSteps
  >[0]['task']
  const drive = async (steps: Step[]): Promise<Run> => {
    const session = currentSession()
    const {resolved, keyMap} = sessionOptions(session, steps)
    const started = Date.now()
    // This call's own id, the only one it has. Assigned and claimed for its test before any asynchronous
    // work, so a call that ends before the driver has a record of it is still one of the test's calls:
    // the driver never learns of such a call, and only the test's last call says how the test ended.
    const id = randomUUID()
    claimCall(task, id)
    // The driver's record of this call, once it makes one: a case the pre-device check finds the keyboard
    // cannot drive never reaches the driver, and is written as an `unsupported` call of its own. The one
    // such case the driver does record is a `type` character Gboard found no key for, which its search
    // knows only on the device.
    let call: DriverRun | undefined
    // Why a call that failed before the driver recorded one ended, which is then all there is to say of
    // it: the error it rejected with, and whether its test's signal had aborted by then.
    let failure: {error: unknown; aborted: boolean} | undefined
    // A call whose test timed out can still be driving when the process ends, and a call nobody waits for
    // settles only as its cleanup does. Its line is owed either way, so it is written here when the call
    // settles and at exit for one that has not, in the state the driver left it.
    const owed = () => callRecord(session, task, id, started, call, failure)
    const unwritten = {out: session.out, record: owed}
    unwrittenCalls.add(unwritten)
    // One line per call, whoever gets there first: `delete` answers whether this is still owed, so a
    // call a flush or the exit backstop already wrote is not written again when it then settles.
    const settled = (record: () => CallRecord) => {
      const written = record()
      if (unwrittenCalls.delete(unwritten)) {
        appendCall(session.out, written)
      }
      options.settled?.(written, call)
    }
    return await driveSteps(
      {
        signal,
        // The core has no test to skip, so an unsupported case is the error the adapter skips on.
        skip: (note: string): never => {
          throw new UnsupportedStepsError(note)
        },
        task,
        onCall: (run) => {
          call = run
        },
      },
      session.device,
      resolved,
      keyMap,
      // The in-process queue is the driver's; this is the device's turn among the other processes of the
      // same command. The driver takes it once the call is recorded and its steps are drivable.
      session.turnAddress === undefined
        ? undefined
        : (work) => takeTurn(session.turnAddress!, signal, work),
    ).then(
      (result) => {
        settled(owed)
        return result
      },
      (error: unknown) => {
        // A failure before the driver made its record has nothing else to say how the call ended.
        failure = {error, aborted: signal.aborted}
        settled(
          // A case the keyboard cannot drive that never reached the driver has only this note to go on.
          // The Gboard search knows a missing key only on the device, so that call has a record of its
          // own, `skipped`, which `owed` writes with the device work it did.
          error instanceof UnsupportedStepsError && call === undefined
            ? () =>
                beforeDeviceRecord({
                  session,
                  task,
                  id,
                  started,
                  outcome: 'unsupported',
                  note: error.note,
                })
            : owed,
        )
        // The runner's own ending for the call, where there is one: `jar(context)` ends a test as skipped
        // on a case the keyboard cannot drive. Without a runner the error is the chain's answer.
        if (options.ended !== undefined) {
          options.ended(error)
        }
        throw error
      },
    )
  }
  return createChain(drive, {reported: options.reported === true})
}

/**
 * Every call whose line `calls.jsonl` is still owed, so a worker that exits with a call in flight leaves
 * one for it rather than none. A test its timeout cut off ends its file while the driver still cleans up
 * after the call, and nothing then awaits the promise that would have written the line.
 *
 * It is also the exactly-once guard the three writers share: a settlement, a flush and the exit backstop
 * each take the call out of this set before they write, and only the one that took it writes a line.
 */
const unwrittenCalls = new Set<{out: string; record: () => CallRecord}>()

/**
 * Write the line of every call this process has not seen settle, in the state the driver has left it, and
 * stop owing it. A runner's adapter calls this when a test file ends, which is the last moment the runner
 * can say a call belongs to a test it ran: a test its timeout cut off ends while the driver still cleans
 * up after its call, and nothing is left to await the promise that would write the line.
 *
 * A call this writes a line for is no longer owed, so its own settlement writes none.
 *
 * Returns how many it wrote.
 */
export function flushCalls(): number {
  let written = 0
  for (const owed of [...unwrittenCalls]) {
    if (unwrittenCalls.delete(owed)) {
      written += 1
      appendCall(owed.out, owed.record())
    }
  }
  return written
}

// The last chance for the lines of the calls that never settled, for a process whose runner has no adapter
// to flush them and for one whose adapter already ended. A worker killed outright writes none, as it
// writes no other line of its last moments either.
process.once('exit', () => {
  try {
    flushCalls()
  } catch {
    // Nothing left to report it to: the process is on its way out.
  }
})

/** What the call and the session agree on, which every record of this run carries. */
function deviceOf(
  session: Session,
): Pick<CallRecord, 'platform' | 'keyboard' | 'layout'> {
  return {
    platform: session.device,
    keyboard: session.keyboard,
    ...(session.layout === undefined ? {} : {layout: session.layout}),
  }
}

/**
 * The line `calls.jsonl` gets for a settled call. `outcome` says in one word what a reader of the calls
 * alone needs: `passed` for a call that returned, `failed` for a page exception, which can be the editor's
 * own failure, or for a case with a malformed step or a touch the driver refused as a mistake in the case
 * (state `case-mistake`), which is the case's own mistake, `unsupported` for a
 * `type` character Gboard's search found no key for, which the keyboard cannot drive, and `driver fault`
 * for every other ending, none of which says anything about the page.
 */
function callRecord(
  session: Session,
  task: {name: string; fails?: boolean | undefined},
  /** This call's own id, which its test claimed it by as it started. */
  id: string,
  started: number,
  run: DriverRun | undefined,
  /**
   * Why a call the driver never recorded ended, once it has: the error it rejected with, and whether its
   * test's signal had aborted by then, which is what makes it an abort rather than a fault.
   */
  failure: {error: unknown; aborted: boolean} | undefined,
): CallRecord {
  // A call the driver never recorded, because `driveSteps` threw before it made one, on iOS between its
  // own imports and the record. It still happened, and a reader classifies it from the same `state` as
  // any other call: `aborted` when its test's signal ended it, else a fault of the driver's own.
  if (run === undefined) {
    // A mistake in the case, which `.run()` rejects before either backend opens a session. The driver
    // never saw it, and it says nothing about the driver: the case is what failed, so it reads as
    // `failed` rather than as a fault, with no `state` of the driver's, as an `unsupported` case has
    // none either.
    if (failure?.error instanceof MalformedStepsError) {
      return beforeDeviceRecord({
        session,
        task,
        id,
        started,
        outcome: 'failed',
        note: failure.error.message,
      })
    }
    const fault =
      failure === undefined ? undefined : guardedErrorMessage(failure.error)
    return {
      version: RECORD_VERSION,
      id,
      name: task.name,
      started,
      ended: Date.now(),
      ...deviceOf(session),
      outcome: 'driver fault',
      ...(fault === undefined ? {} : {note: fault}),
      // A call in flight when the process ends has no failure yet, and is still driving as far as this
      // process knows, as a call the driver recorded and left `driving` is.
      state:
        failure === undefined
          ? 'driving'
          : failure.aborted
            ? 'aborted'
            : 'faulted',
      ...(task.fails === true ? {fails: true as const} : {}),
      ...(fault === undefined ? {} : {fault}),
      artifacts: [],
    }
  }
  const records = failedStepRecords(run)
  const index = records?.findIndex((record) => record.status !== 'done') ?? -1
  const diverging = records?.[index]
  const directory = callDirectory(run)
  const fault = thrownFault(run)
  const outcome =
    run.state === 'complete'
      ? ('passed' as const)
      : run.state === 'page-exception' ||
          isCompositionFailure(run.state) ||
          run.state === 'case-mistake'
        ? ('failed' as const)
        : // A `type` character Gboard has no key for, which its search knows only on the device. The case
          // is one the keyboard cannot drive, as a case the pre-device check skips is, so it reads as
          // `unsupported` rather than as a fault; unlike that one it reached the driver, so it keeps the
          // `state` and the artifacts of the device work it did before the search gave up.
          run.state === 'skipped'
          ? ('unsupported' as const)
          : ('driver fault' as const)
  return {
    version: RECORD_VERSION,
    id,
    name: run.test,
    ...(directory === undefined ? {} : {directory}),
    started,
    ended: Date.now(),
    ...deviceOf(session),
    outcome,
    ...(outcome === 'passed'
      ? {}
      : {note: run.pageException ?? run.reason ?? fault ?? run.state}),
    state: run.state,
    ...(run.fails ? {fails: true as const} : {}),
    ...(run.reason === undefined ? {} : {reason: run.reason}),
    ...(run.pageException === undefined
      ? {}
      : {pageException: run.pageException}),
    ...(fault === undefined ? {} : {fault}),
    ...(run.mistapRetries === undefined
      ? {}
      : {mistapRetries: run.mistapRetries}),
    ...(run.deviceAnswered === undefined
      ? {}
      : {deviceAnswered: run.deviceAnswered}),
    ...(run.deviceUnconfirmed === undefined
      ? {}
      : {deviceUnconfirmed: run.deviceUnconfirmed}),
    ...(run.taps === undefined ? {} : {taps: run.taps}),
    ...(diverging === undefined
      ? {}
      : {
          firstDivergingStep: {
            index,
            type: diverging.type,
            status: diverging.status,
            ...(diverging.reason === undefined
              ? {}
              : {reason: diverging.reason}),
            keys: diverging.keys,
            events: diverging.events,
            textAfter: diverging.textAfter,
          },
        }),
    artifacts: callArtifacts(run),
  }
}

/**
 * The line for a call `.run()` rejected before any device work, so the driver never recorded it: a case
 * with a malformed step, which `failed` on the case's own mistake, and a case the pre-device check found
 * the keyboard cannot drive, which is `unsupported`. Neither carries a `state`, which is the driver's own
 * and which neither reached, nor a `fault`, which is what the driver's own failures leave. A case Gboard's
 * search found no key for is `unsupported` too, but it reached the driver, so `callRecord` writes it with
 * the `state` and artifacts of the device work it did.
 */
function beforeDeviceRecord({
  session,
  task,
  id,
  started,
  outcome,
  note,
}: {
  session: Session
  task: {name: string; fails?: boolean | undefined}
  id: string
  started: number
  outcome: 'failed' | 'unsupported'
  note: string
}): CallRecord {
  return {
    version: RECORD_VERSION,
    id,
    name: task.name,
    started,
    ended: Date.now(),
    ...deviceOf(session),
    outcome,
    note,
    ...(task.fails === true ? {fails: true as const} : {}),
    artifacts: [],
  }
}

/** The session `THUMBJAR_SESSION` names, or the error that says how to get one. */
function currentSession(): Session {
  const file = process.env.THUMBJAR_SESSION
  const session = file === undefined ? undefined : readSession(file)
  if (session === undefined) {
    throw new Error(
      `${
        file === undefined
          ? 'thumbjar has no device session (THUMBJAR_SESSION is not set).'
          : `thumbjar cannot read the device session in ${file}.`
      } ${STARTED_BY_RUN}`,
    )
  }
  return session
}

/** What the driver needs for `steps` on the device `session` describes. */
function sessionOptions(
  session: Session,
  steps: Step[],
): {resolved: ResolvedRunOptions; keyMap: ReturnType<typeof readKeyMap>} {
  return {
    resolved: {
      url: session.pageUrl,
      ...(session.device === 'ios'
        ? {keyboard: session.keyboard}
        : resolveKeyboard(session.keyboard, session.layout)),
      steps,
      out: session.out,
      // The one device of this session, which the transports talk to instead of looking one up in their
      // own environment: a process whose environment names another device still types on this one.
      ...connectionOf(session),
    },
    keyMap: keyMapOf(session),
  }
}

/** How the transports reach the device `session` names, leaving out what it does not name. */
function connectionOf(session: Session): Partial<ResolvedRunOptions> {
  return {
    ...(session.serial === undefined ? {} : {serial: session.serial}),
    ...(session.udid === undefined ? {} : {udid: session.udid}),
    ...(session.iosVersion === undefined
      ? {}
      : {iosVersion: session.iosVersion}),
    ...(session.wdaPath === undefined ? {} : {wdaPath: session.wdaPath}),
    ...(session.appiumUrl === undefined ? {} : {appiumUrl: session.appiumUrl}),
  }
}

/**
 * The key map `thumbjar run`'s preparation walked, read once a session and copied for each call. A driver
 * that finds the map stale empties the copy in the out directory and edits the map it was handed, and
 * neither reaches the call after it: every call types from the map the preparation walked.
 */
function keyMapOf(session: Session): KeyMap | undefined {
  if (preparedMap?.session !== session.id) {
    const file = session.keyMapFile || join(session.out, 'thumbjar-keys.json')
    preparedMap = {session: session.id, map: readKeyMap(file)}
  }
  return preparedMap.map === undefined
    ? undefined
    : structuredClone(preparedMap.map)
}

export type {Jar, Keys, Thumb} from './chain.ts'
export type {Run}
