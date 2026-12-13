// The core: a chain of steps driven on the device `thumbjar run` prepared, with no test runner anywhere
// in its module graph. `thumbjar run` writes the device it prepared to a session file and names it in
// `THUMBJAR_SESSION`; this reads that file, so what a chain types on is decided by the command that
// started the process, not by a runner's configuration.
//
// A runner's adapter wraps this one. `thumbjar/vitest`'s `jar(context)` passes the test's signal and the
// runner's own test object through `driveChain`, and turns {@link UnsupportedStepsError} into a skip.

import {join} from 'node:path'
import {createChain, type ChainState, type Jar} from './chain.ts'
import {driveSteps} from './driver.ts'
import {readKeyMap, type KeyMap} from './key-map.ts'
import {resolveKeyboard} from './keyboard.ts'
import {readSession, type Session} from './session.ts'
import type {ResolvedRunOptions, Run, Step} from './steps.ts'
import {takeTurn} from './turn.ts'

/**
 * A step the keyboard cannot drive, which `run()` rejects with before it touches the device, so a case
 * never runs halfway. `note` names each step it cannot drive, its position, its type and why. A runner's
 * adapter skips the test with it.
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
 * `thumbjar run`. A step the keyboard cannot drive rejects with an {@link UnsupportedStepsError} before
 * any device work.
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
 * call back by, and `ended` is the runner's chance to end the test on the error the call rejected with,
 * which only a runner can do. Neither is a consumer's to pass. The Vitest adapter calls this.
 *
 * `ended` runs inside the chain's own `.run()`, before the promise the caller holds settles, so a chain
 * that ends a test as skipped is still a chain that ran and was awaited.
 */
export function driveChain(options: {
  signal?: AbortSignal
  name?: string
  task?: object
  ended?: (error: unknown) => never
}): {chain: Jar; state: ChainState} {
  const signal = options.signal ?? new AbortController().signal
  // The driver reads a call back by this object's identity, so the runner's own test object is passed
  // through unchanged where there is one, and a chain opened without a runner gets one of its own.
  const task = (options.task ?? {name: options.name ?? 'jar'}) as Parameters<
    typeof driveSteps
  >[0]['task']
  return createChain(async (steps) => {
    const session = currentSession()
    const {resolved, keyMap} = sessionOptions(session, steps)
    return await driveSteps(
      {
        signal,
        // The core has no test to skip, so an unsupported case is the error the adapter skips on.
        skip: (note: string): never => {
          throw new UnsupportedStepsError(note)
        },
        task,
      },
      session.device,
      resolved,
      keyMap,
      // The in-process queue is the driver's; this is the device's turn among the other processes of the
      // same command. The driver takes it once the call is recorded and its steps are drivable.
      session.turnAddress === undefined
        ? undefined
        : (work) => takeTurn(session.turnAddress!, signal, work),
    ).catch((error: unknown) => {
      // The runner's own ending for the call, where there is one: `jar(context)` ends a test as skipped on
      // a case the keyboard cannot drive. Without a runner the error is the chain's answer.
      if (options.ended !== undefined) {
        options.ended(error)
      }
      throw error
    })
  })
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
