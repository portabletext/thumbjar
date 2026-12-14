import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join, resolve} from 'node:path'
import {stripVTControlCharacters} from 'node:util'
import {
  COMMAND_KILL_SECONDS,
  PAGE_URL_READ_SECONDS,
  RUN_COMMAND_KILL_SECONDS,
  DIAGNOSTICS_SECONDS,
  RUN_SERVER_KILL_SECONDS,
  RUN_DEADLINE_SECONDS,
} from '../device/budget.ts'
import {pageUrl as projectPageUrl} from '../device/page-url.ts'
import {
  Deadline,
  entry,
  execute as executeChild,
  termination,
  within,
} from '../process.ts'
import {SESSION_FILE, writeSession} from '../session.ts'
import {serveTurns, type TurnServer} from '../turn.ts'
import {withAdb} from './adb-path.ts'
import {android} from './android.ts'
import {
  DeviceError,
  type Backend,
  type Device,
  type StageContext,
} from './backend.ts'
import {background, stopBackground, type Background} from './child.ts'
import {APPIUM_URL} from './ios/appium.ts'
import {ios} from './ios/backend.ts'
import {writeReport} from './report.ts'
import {androidTool} from './sdk.ts'
import {
  item,
  onTerminal,
  paint,
  pretty,
  QUIET,
  shown,
  WAITING,
} from './terminal.ts'

/** The device kinds a project can name, and the backend that drives each. */
const BACKENDS = {android, ios} as const

type DeviceKind = keyof typeof BACKENDS

/**
 * Runs `file` on the device the project's backend picks. With `boot`, as `thumbjar run` passes it, that boots the
 * `thumbjar` AVD or the `thumbjar` simulator when none is running, and the run closes it however it ends, and the run
 * empties the out directory, when it is a real one and not a symlink, before it writes anything, so it holds this
 * run's files only. Without it, it runs on adb's default device and leaves the out directory as it found it.
 *
 * When the run booted the device itself and closed it, and the run failed as infrastructure by the backend's
 * `retryAfter`, it writes `RETRY` to `timing.txt`, moves the first run's files but `timing.txt`, `phases.log` and
 * `emulator.log` to `attempt-1` in the out directory, and runs once more on a freshly booted device, which adds to
 * those three. Never after a test failure on a reachable device, a device it did not boot, or a stop, and never twice.
 *
 * The whole command, the retry included, ends within `runSeconds`, `RUN_DEADLINE_SECONDS` unless given: once it passes,
 * the run stops the stage it is in as a signal would, logs `RUN TIMED OUT`, starts no retry and closes the device it
 * booted. A deadline that passes once the stages ended, while the run closes the device, is logged after the close,
 * once all the same. When it passes during the retry, or after a first run that failed as infrastructure but before
 * its retry, the line says the retry was cut short and why the first run failed.
 *
 * Returns the last run's test stage status, or 1 when a stage before it failed, the run was stopped or ran out of
 * time, even while it closed the device, or the device it booted could not be closed.
 */
export async function run(
  options: {
    file: string
    config: string
    port: string
  },
  dependencies: Dependencies = {},
): Promise<number> {
  const stop = termination()
  const runSeconds = dependencies.runSeconds ?? RUN_DEADLINE_SECONDS
  const deadline = setTimeout(
    () => stop.abort(new RunTimedOut(runSeconds)),
    runSeconds * 1000,
  )
  const opened: {out?: string} = {}
  try {
    // A terminal saw only the short account, so a run that failed says where the rest of it is.
    const locate = () => {
      if (onTerminal() && opened.out !== undefined) {
        process.stdout.write(
          `  ${paint(['dim'], `logs in ${shown(opened.out)}/`)}\n`,
        )
      }
    }
    let attempt: Attempt
    let retried = false
    // Why the first run failed, once it is retried, for the line that says the deadline cut the retry short.
    let firstFailure: string | undefined
    for (;;) {
      attempt = await once(
        options,
        dependencies,
        stop,
        opened,
        !retried,
        firstFailure,
      )
      const retry =
        !retried && 'status' in attempt.result && attempt.status !== 0
          ? retryOf(attempt)
          : undefined
      if (retry === undefined) {
        const late = attempt.lateTimeout
        if (late !== undefined) {
          // The stages ended on their own, and the deadline passed as the attempt cleaned up after them, which no
          // stage logged: the run says so here, once, whatever the stages returned.
          const during =
            attempt.closed === undefined
              ? 'as it cleaned up'
              : 'while it closed the emulator'
          attempt.note(
            retried
              ? late.cutShort(during, firstFailure)
              : 'status' in attempt.result &&
                  attempt.status !== 0 &&
                  retryOf(attempt, true) !== undefined
                ? late.cutShort(
                    'before the retry could start',
                    withTestLog(attempt.failure, 'vitest.log'),
                  )
                : `${late.message}, ${during}`,
          )
        }
        break
      }
      retried = true
      attempt.note(retry.line)
      appendFileSync(join(retry.out, 'timing.txt'), 'RETRY\n')
      attempt.note(keepFirstAttempt(retry.out))
      // The first run's output stays only where the move took it; one left in place the retry overwrites.
      const log = join(FIRST_ATTEMPT, 'vitest.log')
      firstFailure = withTestLog(
        attempt.failure,
        existsSync(join(retry.out, log)) ? log : undefined,
      )
    }
    if ('error' in attempt.result) {
      // An exception ends the run too, and the error the CLI prints is not the detail the out directory holds.
      locate()
      throw attempt.result.error
    }
    locate()
    return attempt.status
  } finally {
    clearTimeout(deadline)
    stop.dispose()
  }

  /**
   * The line that starts the retry after `attempt`, or `undefined` when it gets none: only a device this run booted
   * and then closed, in a run nobody stopped, that failed as infrastructure by its `timing.txt`. With `stopped`, it
   * answers the retry a run that was stopped would have had.
   */
  function retryOf(
    attempt: Attempt,
    stopped = false,
  ): {line: string; out: string} | undefined {
    const {out, retryAfter} = attempt
    if (
      (stop.signal.aborted && !stopped) ||
      attempt.closed?.closed !== true ||
      out === undefined ||
      retryAfter === undefined
    ) {
      return undefined
    }
    const decision = retryAfter(read(join(out, 'timing.txt')).toString())
    return decision.retry ? {line: decision.line, out} : undefined
  }
}

/** What a caller of `run` can replace, which only its tests do, apart from `boot`. */
type Dependencies = {
  pageUrlSeconds?: number
  runSeconds?: number
  boot?: boolean
  /** Parts of a platform's backend to use instead of its own. */
  backends?: {[Kind in DeviceKind]?: Partial<Backend>}
}

/** The reason `thumbjar run`'s own deadline stops it with, which its PHASE line names. */
class RunTimedOut extends Error {
  constructor(seconds: number) {
    super(
      `RUN TIMED OUT: thumbjar run stopped itself after ${seconds} seconds, its own limit, retry included`,
    )
  }

  /**
   * The PHASE line for a deadline that passed `when` the retry would have run, with `failure`, why the first run
   * failed, so a reader of that line alone knows it was not the time that failed the first run.
   */
  cutShort(when: string, failure: string | undefined): string {
    return `${this.message}, ${when}. The first run failed: ${failure ?? 'see phases.log'}`
  }
}

/**
 * Vitest's heading for a failure: `FAIL`, the project's name when it has one, `|en|` off a terminal, then the test
 * file's path, followed by ` > ` and the test's name, or by ` [ ` and the path again for a file that did not load.
 */
const FAIL_HEADING =
  /^FAIL\s+(?:\|[^|]+\|\s+|\S+\s+)?\S+\.[cm]?[jt]sx?(?:\s+[>[]\s|$)/

/** How many of Vitest's `FAIL` headings the account of a failed test stage names, and how long each may be. */
const FAILURES_NAMED = 3
const FAILURE_CHARACTERS = 200

/**
 * Why a test stage that exited with `status` failed, in the words the run printed: its `tests rc` line, then the
 * first of Vitest's `FAIL` headings in `output`, which name the failing tests, or the file when it did not load,
 * each cut short if long. The rest is in the stage's `vitest.log`, which `withTestLog` points to.
 */
function testFailure(status: number, output: string): string {
  const failing = [
    ...new Set(
      stripVTControlCharacters(output)
        .split('\n')
        .map((line) => line.trim().replace(/\s+/g, ' '))
        .filter((line) => FAIL_HEADING.test(line)),
    ),
  ]
    .slice(0, FAILURES_NAMED)
    .map((line) =>
      line.length > FAILURE_CHARACTERS
        ? `${line.slice(0, FAILURE_CHARACTERS - 1)}…`
        : line,
    )
  return [`tests rc=${status}`, ...failing].join('; ')
}

/**
 * `failure`, why an attempt failed, with where its test stage's whole output is, `log` in out, when that is why:
 * the account names only a few failures, and the log may say what the reporter did not.
 */
function withTestLog(
  failure: string | undefined,
  log: string | undefined,
): string | undefined {
  return failure?.startsWith('tests rc=') && log !== undefined
    ? `${failure}; see ${log}`
    : failure
}

/** The files of `out` both runs add to, the first's lines above the retry's, which stay where they are. */
const COMBINED = new Set(['timing.txt', 'phases.log', 'emulator.log'])

/** Where the first run's other files go before the retry, so the retry's stages, which overwrite theirs, keep them. */
const FIRST_ATTEMPT = 'attempt-1'

/**
 * Moves everything the first run wrote to `out`, but the combined `timing.txt`, `phases.log` and `emulator.log`, into
 * `out/attempt-1`, so the retry starts with none of the first run's other files and overwrites none of them. Answers
 * the line that says where they went and which stayed where they are. An `out` that is a symlink it leaves as it is,
 * as `empty` does, since what it points at may hold files that are not this run's. A failure to make or read the
 * archive leaves every file in place, as a failed move leaves its own, and the retry runs all the same.
 */
function keepFirstAttempt(out: string): string {
  const kept = join(out, FIRST_ATTEMPT)
  let names: string[]
  try {
    if (lstatSync(out).isSymbolicLink()) {
      return "out is a symlink, so the first run's files stay in it and the retry may overwrite them"
    }
    mkdirSync(kept, {recursive: true})
    names = readdirSync(out)
  } catch (error) {
    return `first run's files not moved to ${kept} (${String(error)}), so the retry may overwrite them`
  }
  const left: string[] = []
  for (const name of names) {
    if (!COMBINED.has(name) && name !== FIRST_ATTEMPT) {
      try {
        renameSync(join(out, name), join(kept, name))
      } catch {
        left.push(name)
      }
    }
  }
  return `first run's files moved to ${kept}${left.length === 0 ? '' : `, but for ${left.join(', ')}, which the retry may overwrite`}`
}

/** One run on one device: what its stages ended with, the close of the device, and where it wrote. */
type Attempt = {
  result: {status: number} | {error: unknown}
  /** The status the attempt ends the run with when it is the last. */
  status: number
  closed: {closed: boolean; line: string} | undefined
  out: string | undefined
  /** Why the stages failed, in the words of the line that said so, when they ran to a failure. */
  failure: string | undefined
  /** The backend's retry rule, once the config read named the platform. */
  retryAfter: Backend['retryAfter'] | undefined
  /**
   * The deadline, when it passed after the stages ended, so no stage logged it: while they stopped what they had
   * started, or while the attempt closed the device.
   */
  lateTimeout: RunTimedOut | undefined
  /** Logs a line as the attempt's PHASE lines are logged. */
  note: (line: string) => void
}

/**
 * Chooses a device, runs the stages on it and closes the device it booted, however the stages ended. `empties` is
 * whether the stages empty the out directory first, which only the first attempt of a `thumbjar run` does.
 */
async function once(
  options: {file: string; config: string; port: string},
  dependencies: Dependencies,
  stop: ReturnType<typeof termination>,
  opened: {out?: string},
  empties: boolean,
  firstFailure: string | undefined,
): Promise<Attempt> {
  const current: Opened = {firstFailure}
  let result: {status: number} | {error: unknown}
  try {
    result = {
      status: await stages(
        options,
        {...dependencies, empties: empties && (dependencies.boot ?? false)},
        stop,
        current,
      ),
    }
  } catch (error) {
    result = {error}
  }
  if (current.out !== undefined) {
    opened.out = current.out
  }
  // Runs after a stop too, so the termination handlers stay in place: a second Ctrl-C does not cut the close short.
  const closed = await current.device?.close()
  const note =
    current.note ?? ((line: string) => process.stdout.write(`${line}\n`))
  if (closed !== undefined) {
    note(closed.line)
  }
  // A stop that arrived during the close fails the run too, whatever the stages returned.
  const status =
    'status' in result &&
    (closed?.closed === false || stop.signal.aborted) &&
    result.status === 0
      ? 1
      : 'status' in result
        ? result.status
        : 1
  return {
    result,
    status,
    closed,
    out: current.out,
    note,
    failure: current.failure,
    retryAfter: current.retryAfter,
    lateTimeout:
      stop.signal.reason instanceof RunTimedOut && current.timedOut !== true
        ? stop.signal.reason
        : undefined,
  }
}

/** What `stages` tells the attempt it runs in, as it runs, and what the attempt tells it. */
type Opened = {
  device?: Device
  note?: (line: string) => void
  out?: string
  /** Why the stages failed, as the line that said so, once they have. */
  failure?: string
  /** The backend's retry rule, once the config read named the platform. */
  retryAfter?: Backend['retryAfter']
  /** Why the first run failed, in the retry. */
  firstFailure?: string | undefined
  /** Set once the stages have logged that the deadline stopped them. */
  timedOut?: boolean
}

async function stages(
  options: {file: string; config: string; port: string},
  dependencies: Dependencies & {
    /** Empty the out directory before writing to it, as the first attempt of a `thumbjar run` does. */
    empties: boolean
  },
  stop: ReturnType<typeof termination>,
  opened: Opened,
): Promise<number> {
  const {file, config, port} = options
  const env = runEnvironment(port)
  const execute: typeof executeChild = (command, args, options) =>
    executeChild(command, args, {env, ...options})
  const serverStop = new AbortController()
  const command = entry('bin')
  const terminal = onTerminal()
  let booted = epoch()
  let out = ''
  // Whether this attempt has reported, so a stop after the normal path's report never reports again.
  let reported = false
  // The device the config read named, once it has, which the entry for a command that failed before it
  // typed carries: there is then no call to read the platform off.
  let devicePlatform: DeviceKind | undefined
  const timing = (line: string, print = false) => {
    const text = `${line}\n`
    appendFileSync(join(out, 'timing.txt'), text)
    // `BOOTED` and `DONE` time the run for CI's log; a terminal gets the account below instead.
    if (print && !terminal) {
      process.stdout.write(text)
    }
  }
  const begin = (directory: string, empties = false) => {
    out = directory
    opened.out = directory
    mkdirSync(out, {recursive: true})
    if (empties && !empty(out)) {
      phase('out is a symlink, left as it is')
    }
    opened.note = phase
    // A device the run boots writes `BOOTED` once it is up.
    if (!opened.device?.boots) {
      timing(`BOOTED at ${booted}`, true)
    }
  }
  /** One line of the terminal's account of the run. Off a terminal every PHASE line is the account. */
  const say = (message: string) => {
    if (terminal) {
      process.stdout.write(`${message}\n`)
    }
  }
  /**
   * One PHASE line, to `phases.log` always and to a terminal unless `quiet`, which marks a line that says only
   * that a stage went as it should, or `WAITING`, the one such line the device stage does not mark itself. A
   * terminal is shown every other line, so a failure is never lost to a filter.
   */
  const phase = (message: string, options?: {quiet: true}) => {
    const now = new Date()
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
      .map((value) => String(value).padStart(2, '0'))
      .join(':')
    const line = `PHASE ${time} ${message}\n`
    appendFileSync(join(out, 'phases.log'), line)
    if (terminal) {
      if (options?.quiet !== true && !WAITING.test(message)) {
        process.stdout.write(`${pretty(message)}\n`)
      }
    } else {
      process.stdout.write(line)
    }
  }
  const log = (message: string, options?: {quiet: true}) => {
    stop.signal.throwIfAborted()
    phase(message, options)
    return Promise.resolve()
  }
  const skipped = () => timing(`CHECKED skipped at ${epoch()}`)
  /**
   * `verdict.json` and the job summary from the records the command's workers left, with `status`, the
   * command's own, and the device the run prepared, which a command that failed before it typed left no
   * call to name. Reporting is a diagnostic, so a failure here never fails the run.
   *
   * Once per run: the abort handler reports what a run cut short did reach, and a stop that lands after
   * the normal path already reported would otherwise append the summary table to `GITHUB_STEP_SUMMARY` a
   * second time. The verdict's own merge keeps the JSON right either way; the table has no such merge.
   */
  const report = (status: number) => {
    if (reported) {
      return
    }
    reported = true
    try {
      const summary = writeReport({
        out,
        status,
        ...(devicePlatform === undefined ? {} : {platform: devicePlatform}),
      })
      const summaryFile = process.env.GITHUB_STEP_SUMMARY
      if (summary !== undefined && summaryFile) {
        appendFileSync(summaryFile, summary)
      }
    } catch (error) {
      console.warn(`verdict.json not written: ${String(error)}`)
    }
  }
  /** Logs the line a stage failed with, which is then why the run failed. */
  const failed = async (message: string) => {
    opened.failure = message
    await log(message)
  }
  let server: Promise<unknown> | undefined
  const kept: Background[] = []
  let removeAdb = () => {}
  // The device's turn among the worker processes of the command, served from the test stage's start to its
  // end. Only this run hands it out, so the turn ends with the command whatever a worker does with it.
  let turns: TurnServer | undefined
  try {
    const pageUrlSeconds = dependencies.pageUrlSeconds ?? PAGE_URL_READ_SECONDS
    // The read runs the project's setup files and the file's own imports, which call adb by name, so it gets the
    // adb the stages after it get: the Android SDK's, where there is one. It cannot wait for the device choice to
    // name that adb, since the project the read finds is what names the platform the choice is for. Only a run that
    // chooses a device looks one up, as a run that leaves adb its default device leaves PATH alone too.
    const sdkAdb =
      dependencies.boot === true
        ? androidTool('adb', process.platform).path
        : undefined
    const readAdb = sdkAdb === undefined ? undefined : withAdb(sdkAdb, env.PATH)
    let discovery
    try {
      discovery = await readConfig([config, file], {
        env: readAdb === undefined ? env : {...env, PATH: readAdb.path},
        seconds: pageUrlSeconds,
        signal: stop.signal,
      })
    } finally {
      readAdb?.remove()
    }
    const found = projectAnswer(discovery.stdout)
    let backend: Backend | undefined
    if ('page' in found) {
      // The project's device decides which backend drives the stages, and how the run reads its own `timing.txt`.
      backend = {
        ...BACKENDS[found.device],
        ...dependencies.backends?.[found.device],
      }
      // What every call of this run types on, which the report names when no call wrote its platform.
      devicePlatform = found.device
      opened.retryAfter = backend.retryAfter
      opened.device = await backend.choose({
        boot: dependencies.boot ?? false,
        signal: stop.signal,
        keyboard: found.keyboard,
        execute,
      })
      if (opened.device.adb !== undefined) {
        // Every stage calls adb by name, so they run the one the device was chosen with.
        const adb = withAdb(opened.device.adb, env.PATH)
        env.PATH = adb.path
        removeAdb = adb.remove
      }
    }
    // `thumbjar run` starts from an empty out; its retry does not, so it keeps the first run's files.
    begin(outOf(found.root), dependencies.empties)
    if (!('page' in found) || backend === undefined) {
      await failed(
        `PREP FAILED: find the device project of ${file} in ${config}: ${
          ('error' in found ? found.error : undefined) ??
          (discovery.status === 124 || discovery.status === 137
            ? `Vitest did not resolve the config and collect the file's tests within ${pageUrlSeconds} seconds`
            : `the reader exited with status ${discovery.status} and no answer`)
        }`,
      )
      skipped()
      return 1
    }
    // The test stage's cap, for the tests Vitest collected from the file.
    const seconds = String(found.seconds)
    // The head of the terminal's account, printed once the run knows what it is about to run.
    say(
      `\n${paint(['bold'], 'thumbjar')}  ${file} ${paint(['dim'], '·')} ${found.keyboard} keyboard\n`,
    )
    const device = opened.device!
    for (const note of device.notes) {
      await log(note)
    }
    if (device.error !== undefined) {
      await failed(`PREP FAILED: ${device.error}`)
      skipped()
      return 1
    }
    try {
      const started = await device.start(out, stop.signal, phase)
      // Every later stage talks to this device: `ANDROID_SERIAL` on Android, the UDID and version on iOS.
      Object.assign(env, started.env)
      if (started.booted !== undefined) {
        booted = started.booted
        timing(`BOOTED at ${booted}`, true)
      }
    } catch (error) {
      if (!(error instanceof DeviceError) || stop.signal.aborted) {
        throw error
      }
      await failed(`PREP FAILED: ${error.message}`)
      skipped()
      return 1
    }
    const pageUrl = projectPageUrl(found.page, port)
    await log('http server', QUIET)
    const httpOutput = (chunk: Buffer) =>
      appendFileSync(join(out, 'http.log'), chunk)
    writeFileSync(join(out, 'http.log'), '')
    server = execute(
      process.execPath,
      [command, 'serve', dirname(found.page), '--port', port],
      {
        killAfter: RUN_SERVER_KILL_SECONDS,
        signal: AbortSignal.any([stop.signal, serverStop.signal]),
        stdout: httpOutput,
        stderr: httpOutput,
      },
    ).catch(() => {})
    // On a terminal the prep's own output, the diagnose dump and every device line among it, goes to this file; the
    // PHASE lines in it are in `phases.log` too, and a failure is printed whatever the output went.
    const prepareLog = join(out, 'prepare.log')
    let prepareOutput: (chunk: Buffer) => void = (chunk) => {
      process.stdout.write(chunk)
    }
    let prepareErrors: (chunk: Buffer) => void = (chunk) => {
      process.stderr.write(chunk)
    }
    if (terminal) {
      writeFileSync(prepareLog, '')
      prepareOutput = (chunk) => appendFileSync(prepareLog, chunk)
      prepareErrors = prepareOutput
      say(
        item(
          'active',
          `preparing device for ${found.keyboard}`,
          shown(prepareLog),
        ),
      )
    }
    const context: StageContext = {
      out,
      keyboard: found.keyboard,
      ...(found.layout === undefined ? {} : {layout: found.layout}),
      pageUrl,
      booted,
      reused: device.reused,
      env,
      signal: stop.signal,
      execute,
      output: prepareOutput,
      errors: prepareErrors,
      log,
      timing: (line) => timing(line),
      keep: (child) => {
        const running = background(child)
        kept.push(running)
        return running
      },
    }
    const deviceCheck = async () => {
      const {text, ok} = await backend.check(context)
      // A device still there after a failed test stage explains nothing; one that is lost or unreadable explains it.
      await log(`device check: ${text}`, ...(ok ? [QUIET] : []))
    }
    const prepareStarted = Date.now()
    const prepared = await backend.prepare(context)
    if (prepared.status !== 0) {
      const {failure} = prepared
      opened.failure =
        failure ?? `the preparation failed with status ${prepared.status}`
      for (const line of prepared.timing ?? []) {
        timing(line)
      }
      if (failure === undefined) {
        // A prep that logged no reason, because it died or failed in a way it has no line for, still failed.
        say(
          item(
            'failed',
            `the preparation failed with status ${prepared.status}`,
          ),
        )
      } else {
        // The prep logged it to `phases.log` and its own output, which a terminal no longer shows.
        say(pretty(failure))
      }
      if (terminal) {
        // Everything the prep wrote while the terminal was not watching, its stderr among it, so the failure
        // reads as it did before the output moved to the file: the reason alone is rarely the whole of it.
        const output = read(prepareLog)
        if (output.length > 0) {
          process.stdout.write(output)
          if (output.at(-1) !== 10) {
            process.stdout.write('\n')
          }
        }
      }
      await deviceCheck()
      return 1
    }
    backend.record?.(context, Number(seconds))
    // One device, one driver: the workers of the command take turns here, and the run arbitrates because it
    // outlives every one of them. A worker that dies closes its connection and the turn passes on.
    turns = await serveTurns()
    // The device is ready to type, so the command the run starts can open it. Every stage after this one
    // runs with `THUMBJAR_SESSION` naming the file, which `openJar` reads in place of a runner's config.
    const sessionFile = join(out, SESSION_FILE)
    writeSession(sessionFile, {
      device: found.device,
      keyboard: found.keyboard,
      ...(found.layout === undefined ? {} : {layout: found.layout}),
      pageUrl,
      out,
      keyMapFile: join(out, 'thumbjar-keys.json'),
      turnAddress: turns.address,
      ...(env.ANDROID_SERIAL === undefined ? {} : {serial: env.ANDROID_SERIAL}),
      ...(env.THUMBJAR_IOS_UDID === undefined
        ? {}
        : {
            udid: env.THUMBJAR_IOS_UDID,
            ...(env.THUMBJAR_IOS_VERSION === undefined
              ? {}
              : {iosVersion: env.THUMBJAR_IOS_VERSION}),
            appiumUrl: APPIUM_URL,
          }),
    })
    env.THUMBJAR_SESSION = sessionFile
    // Appended under the line that announced the stage, never over it: the run owns no row it has written,
    // and anything else that printed while the prep ran stays where the reader saw it.
    say(
      item(
        'done',
        `device prepared for ${found.keyboard}`,
        `${Math.round((Date.now() - prepareStarted) / 1000)}s`,
      ),
    )
    await log(`tests start, ${file} under ${seconds} seconds`, QUIET)
    // Vitest's own reporter output follows, on a terminal as everywhere else.
    say(item('active', 'running tests', `${file}, up to ${seconds}s`))
    say('')
    appendFileSync(join(out, 'vitest.log'), '')
    const testOutput = (chunk: Buffer) => {
      appendFileSync(join(out, 'vitest.log'), chunk)
      process.stdout.write(chunk)
    }
    let tests = {status: 1}
    try {
      tests = await execute(
        process.execPath,
        [
          entry('vitest/tests'),
          vitestNode(),
          resolve(config),
          found.project,
          found.file,
        ],
        {
          seconds: Number(seconds),
          killAfter: RUN_COMMAND_KILL_SECONDS,
          signal: stop.signal,
          stdout: testOutput,
          stderr: testOutput,
        },
      )
    } catch (error) {
      stop.signal.throwIfAborted()
      testOutput(
        Buffer.from(
          `Unable to start Vitest: ${error instanceof Error ? error.message : String(error)}\n`,
        ),
      )
    } finally {
      // The stage that types has ended, so the turn goes with it: a process that outlived the command has
      // nothing left to take it from, and the diagnostics after this stage drive the device themselves.
      const serving = turns
      turns = undefined
      await serving?.close()
    }
    // Whatever the command left in `calls.jsonl` and `tests.jsonl`, now that every worker of it has
    // exited and written its lines. It runs before the device check so a reader has the verdict whatever
    // the diagnostics then find.
    report(tests.status)
    if (tests.status !== 0) {
      opened.failure = testFailure(
        tests.status,
        read(join(out, 'vitest.log')).toString(),
      )
    }
    // A zero is the account the `running` line above already promised; any other status is the failure itself.
    await log(
      `tests rc=${tests.status}`,
      ...(tests.status === 0 ? [QUIET] : []),
    )
    if (tests.status === 0) {
      skipped()
    } else {
      await deviceCheck()
    }
    try {
      await within(
        DIAGNOSTICS_SECONDS,
        COMMAND_KILL_SECONDS,
        stop.signal,
        (signal) => backend.diagnostics(context, signal, tests.status),
      )
    } catch (error) {
      stop.signal.throwIfAborted()
      if (!(error instanceof Deadline)) {
        throw error
      }
      await log(`diagnostics after the tests rc=${error.status}`)
    }
    timing(`DONE at ${epoch()}`, true)
    return tests.status
  } catch (error) {
    if (stop.signal.aborted) {
      if (out === '') {
        // Stopped before Vitest resolved its root, which defaults to the working directory. Empties as the run that
        // reached the root would have, so an interrupted run leaves no more of an earlier run's files than it does.
        begin(outOf(undefined), dependencies.empties)
      }
      // Whatever the workers wrote before the stop. A run cut short reports the device work it did reach,
      // as it did when each test file wrote its own entries as it ended.
      report(1)
      if (stop.signal.reason instanceof RunTimedOut) {
        phase(
          opened.firstFailure === undefined
            ? stop.signal.reason.message
            : stop.signal.reason.cutShort(
                'and cut the retry short',
                opened.firstFailure,
              ),
        )
        opened.timedOut = true
      }
      return 1
    }
    throw error
  } finally {
    serverStop.abort()
    // The command has ended, so nothing is left to hand the device to.
    await turns?.close()
    await Promise.all([server, ...kept.map(stopBackground)])
    removeAdb()
  }
}

/** The environment `thumbjar run` on `port` gives its children, the config reader among them. */
function runEnvironment(port: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    THUMBJAR_RUN_CHECK: entry('run/check'),
    THUMBJAR_PAGE_PORT: port,
  }
}

/** The Vitest config reader, `vitest/project`, on `args`: the config, then the file to find the project of, if any. */
function readConfig(
  args: string[],
  options: {env: NodeJS.ProcessEnv; seconds: number; signal: AbortSignal},
) {
  return executeChild(
    process.execPath,
    [entry('vitest/project'), process.cwd(), ...args],
    {
      // Vitest's CLI sets these before it resolves the config, so a config that branches on them selects here
      // what the test stage runs. Only the reader gets them.
      env: {
        ...options.env,
        NODE_ENV: process.env.NODE_ENV ?? 'test',
        VITEST: 'true',
        TEST: 'true',
      },
      seconds: options.seconds,
      killAfter: COMMAND_KILL_SECONDS,
      signal: options.signal,
      stderr: (chunk) => process.stderr.write(chunk),
    },
  )
}

/**
 * Removes everything in `directory`, keeping the directory itself, which may be open in a file browser. A child that
 * is a symlink goes as the link it is, leaving what it points at. Answers whether it emptied: a `directory` that is
 * itself a symlink it leaves alone, as deleting through the link would reach files that are not this run's.
 */
function empty(directory: string): boolean {
  if (lstatSync(directory).isSymbolicLink()) {
    return false
  }
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    rmSync(
      join(directory, entry.name),
      // Never recursive through a link: the walk would delete the target's files, not the link.
      entry.isSymbolicLink() ? {force: true} : {recursive: true, force: true},
    )
  }
  return true
}

/** `out` under the Vitest root, or under the working directory, Vitest's default root, when it never resolved one. */
function outOf(root: string | undefined) {
  return join(root ?? process.cwd(), 'out')
}

function epoch() {
  return Math.floor(Date.now() / 1000)
}

type Answer =
  | {
      project: string
      device: DeviceKind
      keyboard: string
      layout?: string
      page: string
      file: string
      root: string
      /** The test stage's cap, in seconds, for the tests Vitest collected from the file. */
      seconds: number
    }
  | {error?: string; root?: string}

function projectAnswer(stdout: string): Answer {
  const last = stdout.trimEnd().split('\n').at(-1)
  try {
    const answer: unknown = JSON.parse(last ?? '')
    if (typeof answer === 'object' && answer !== null) {
      const fields = answer as Record<string, unknown>
      const root = typeof fields.root === 'string' ? fields.root : undefined
      if (
        typeof fields.project === 'string' &&
        (fields.device === 'android' || fields.device === 'ios') &&
        typeof fields.keyboard === 'string' &&
        typeof fields.page === 'string' &&
        typeof fields.file === 'string' &&
        Number.isSafeInteger(fields.seconds) &&
        (fields.seconds as number) > 0 &&
        root !== undefined
      ) {
        return {
          project: fields.project,
          device: fields.device,
          keyboard: fields.keyboard,
          ...(typeof fields.layout === 'string' ? {layout: fields.layout} : {}),
          page: fields.page,
          file: fields.file,
          root,
          seconds: fields.seconds as number,
        }
      }
      return {
        ...(typeof fields.error === 'string' ? {error: fields.error} : {}),
        ...(root === undefined ? {} : {root}),
      }
    }
  } catch {}
  return {}
}

function read(file: string): Buffer {
  try {
    return readFileSync(file)
  } catch {
    return Buffer.alloc(0)
  }
}

function vitestNode() {
  return createRequire(join(process.cwd(), 'package.json')).resolve(
    'vitest/node',
  )
}
