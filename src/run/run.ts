import {spawn, type ChildProcess} from 'node:child_process'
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
import {dirname, isAbsolute, join, relative, resolve} from 'node:path'
import {stripVTControlCharacters, styleText} from 'node:util'
import {
  COMMAND_READ_SECONDS,
  COMMAND_KILL_SECONDS,
  PAGE_URL_READ_SECONDS,
  RUN_TEST_KILL_SECONDS,
  PREP_KILL_SECONDS,
  DIAGNOSTICS_SECONDS,
  RUN_SERVER_KILL_SECONDS,
  RUN_DEADLINE_SECONDS,
  KILL_GRACE_SECONDS,
} from '../device/budget.ts'
import {pageUrl as projectPageUrl} from '../device/page-url.ts'
import {
  Deadline,
  entry,
  execute as executeChild,
  killGroup,
  termination,
  within,
} from '../process.ts'
import {withAdb} from './adb-path.ts'
import {chooseDevice, DeviceError, type Device} from './device.ts'
import {retryAfter} from './retry.ts'

/**
 * Runs `file` on the device `chooseDevice` picks. With `boot`, as `thumbjar run` passes it, that boots the `thumbjar`
 * AVD when no device is running, and the run closes it however it ends, and the run empties the out directory, when
 * it is a real one and not a symlink, before it writes anything, so it holds this run's files only. Without it, it runs
 * on adb's default device and leaves the out directory as it found it.
 *
 * When the run spawned the emulator itself and closed it, and the run failed as infrastructure by `retryAfter`, its
 * emulator never booted, adb lost it, or Gboard setup failed or its Japanese dictionary never loaded, it writes
 * `RETRY` to `timing.txt`, moves the first run's files but `timing.txt`, `phases.log` and `emulator.log` to
 * `attempt-1` in the out directory, and runs once more on a freshly booted emulator, which adds to those three. Never
 * after a test failure on a reachable device, a device it did not boot, or a stop, and never twice.
 *
 * The whole command, the retry included, ends within `runSeconds`, `RUN_DEADLINE_SECONDS` unless given: once it passes,
 * the run stops the stage it is in as a signal would, logs `RUN TIMED OUT`, starts no retry and closes the emulator it
 * booted. A deadline that passes once the stages ended, while the run closes the emulator, is logged after the close,
 * once all the same. When it passes during the retry, or after a first run that failed as infrastructure but before
 * its retry, the line says the retry was cut short and why the first run failed.
 *
 * Returns the last run's test stage status, or 1 when a stage before it failed, the run was stopped or ran out of
 * time, even while it closed the emulator, or the emulator it booted could not be closed.
 */
export async function run(
  options: {
    file: string
    config: string
    port: string
  },
  dependencies: {
    pageUrlSeconds?: number
    runSeconds?: number
    boot?: boolean
    chooseDevice?: typeof chooseDevice
  } = {},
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
   * The line that starts the retry after `attempt`, or `undefined` when it gets none: only an emulator this run spawned
   * and then closed, in a run nobody stopped, that failed as infrastructure by its `timing.txt`. With `stopped`, it
   * answers the retry a run that was stopped would have had.
   */
  function retryOf(
    attempt: Attempt,
    stopped = false,
  ): {line: string; out: string} | undefined {
    const {out} = attempt
    if (
      (stop.signal.aborted && !stopped) ||
      attempt.closed?.closed !== true ||
      out === undefined
    ) {
      return undefined
    }
    const decision = retryAfter(read(join(out, 'timing.txt')).toString())
    return decision.retry ? {line: decision.line, out} : undefined
  }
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
  /**
   * The deadline, when it passed after the stages ended, so no stage logged it: while they stopped what they had
   * started, or while the attempt closed the emulator.
   */
  lateTimeout: RunTimedOut | undefined
  /** Logs a line as the attempt's PHASE lines are logged. */
  note: (line: string) => void
}

/**
 * Chooses a device, runs the stages on it and closes the emulator it booted, however the stages ended. `empties` is
 * whether the stages empty the out directory first, which only the first attempt of a `thumbjar run` does.
 */
async function once(
  options: {file: string; config: string; port: string},
  dependencies: {
    pageUrlSeconds?: number
    boot?: boolean
    chooseDevice?: typeof chooseDevice
  },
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
    lateTimeout:
      stop.signal.reason instanceof RunTimedOut && current.timedOut !== true
        ? stop.signal.reason
        : undefined,
  }
}

/**
 * Whether the run prints the short account a person at a terminal can read, keeping the detail in `out`. Off a
 * terminal, in CI and through a pipe, every line goes to stdout as it always did.
 */
function onTerminal(): boolean {
  return process.stdout.isTTY === true
}

/**
 * `text` in `styles`, for stdout. `styleText` reads the stream, NO_COLOR and FORCE_COLOR, so a pipe, a dumb
 * terminal and a reader who asked for no colour all get the text alone.
 */
function paint(styles: Parameters<typeof styleText>[0], text: string): string {
  return styleText(styles, text, {stream: process.stdout})
}

/** A path as the reader of a terminal in the working directory knows it, `out/prepare.log`, else in full. */
function shown(path: string): string {
  const inside = relative(process.cwd(), path)
  return inside === '' || inside.startsWith('..') || isAbsolute(inside)
    ? path
    : inside
}

const MARKS = {
  done: {sign: '\u2713', colour: 'green'},
  failed: {sign: '\u2717', colour: 'red'},
  active: {sign: '\u25b8', colour: 'cyan'},
} as const

/** The column the dim detail of a stage starts in, so the durations of the stages above each other line up. */
const DETAIL_COLUMN = 29

/**
 * One line of the terminal's checklist: the mark of the stage, what it did, and its detail, a duration or a path,
 * dim after it. A failed stage says the whole of why in red; nothing of a line is left out to fit the column.
 */
function item(
  kind: keyof typeof MARKS,
  label: string,
  detail?: string,
): string {
  const {sign, colour} = MARKS[kind]
  const text = kind === 'failed' ? paint([colour], label) : label
  const line = `  ${paint([colour], sign)} ${text}`
  if (detail === undefined) {
    return line
  }
  const width = 4 + label.length
  return `${line}${' '.repeat(Math.max(2, DETAIL_COLUMN - width))}${paint(['dim'], detail)}`
}

/** A line under a stage that tells the reader where the run is, which the stage's own mark then answers. */
function note(message: string): string {
  return `    ${paint(['dim'], message)}`
}

/**
 * The terminal's rendering of a PHASE line: the checklist item it is, for the lines the run knows, and the line
 * itself, indented, for any other. Every line reaches the terminal either way: this chooses how it reads, not
 * whether it is shown.
 */
function pretty(message: string): string {
  if (
    /^(PREP FAILED|DEVICE NOT CLOSED|RUN TIMED OUT)/.test(message) ||
    /^tests rc=/.test(message) ||
    /^diagnostics after the tests rc=/.test(message) ||
    /^device check: /.test(message)
  ) {
    return item('failed', message)
  }
  const device = /^device: ([^]*)$/.exec(message)
  if (device === null) {
    return `  ${message}`
  }
  const rest = device[1]!
  const booted = /^([^]*) booted in (\d+s)$/.exec(rest)
  if (booted !== null) {
    return item('done', `${booted[1]!} booted`, booted[2]!)
  }
  if (/^closed /.test(rest) || / has exited$/.test(rest)) {
    return item('done', rest)
  }
  const booting = /^(booting the .*?), its output in (.+)$/.exec(rest)
  if (booting !== null) {
    // The boot announces itself as the prep does, and the `booted` line above is the stage's own mark.
    return item('active', booting[1]!, shown(booting[2]!))
  }
  // The choice as it happens: which device the run picked, and why there was more than one.
  return note(rest)
}

/**
 * The one line a terminal is not shown that the stage does not mark quiet itself: the wait for Android to finish
 * booting, which the ▸ above it and the ✓ below it already say. It is in `phases.log` as every PHASE line is.
 */
const WAITING = /^device: waiting for \S+ to finish booting$/

/**
 * A PHASE line a terminal is not shown: one that says only that a stage the run always takes went as it should. Any
 * other line, a failure or a message added later among them, reaches the terminal without being named here.
 */
const QUIET = {quiet: true} as const

/** What `stages` tells the attempt it runs in, as it runs, and what the attempt tells it. */
type Opened = {
  device?: Device
  note?: (line: string) => void
  out?: string
  /** Why the stages failed, as the line that said so, once they have. */
  failure?: string
  /** Why the first run failed, in the retry. */
  firstFailure?: string | undefined
  /** Set once the stages have logged that the deadline stopped them. */
  timedOut?: boolean
}

async function stages(
  options: {file: string; config: string; port: string},
  dependencies: {
    pageUrlSeconds?: number
    boot?: boolean
    chooseDevice?: typeof chooseDevice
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
    // An emulator the run boots writes `BOOTED` once it is up.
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
  }
  const skipped = () => timing(`CHECKED skipped at ${epoch()}`)
  /** Logs the line a stage failed with, which is then why the run failed. */
  const failed = async (message: string) => {
    opened.failure = message
    await log(message)
  }
  const deviceCheck = async () => {
    const checked = await execute(
      process.execPath,
      [entry('run/check'), join(out, 'timing.txt')],
      {
        seconds: COMMAND_READ_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal: stop.signal,
        stderr: (chunk) => process.stderr.write(chunk),
      },
    )
    const message = `device check: ${checked.stdout.trimEnd()}${checked.status !== 0 ? `${checked.stdout ? '\n' : ''}unchecked` : ''}`
    // A device still there after a failed test stage explains nothing; one that is lost or unreadable explains it.
    await log(message, ...(message === 'device check: device' ? [QUIET] : []))
  }
  let server: Promise<unknown> | undefined
  let recorder: Recorder | undefined
  let removeAdb = () => {}
  try {
    opened.device = await (dependencies.chooseDevice ?? chooseDevice)({
      boot: dependencies.boot ?? false,
      signal: stop.signal,
    })
    if (opened.device.adb !== undefined) {
      // Every stage calls adb by name, so they run the one the device was chosen with.
      const adb = withAdb(opened.device.adb, env.PATH)
      env.PATH = adb.path
      removeAdb = adb.remove
    }
    const pageUrlSeconds = dependencies.pageUrlSeconds ?? PAGE_URL_READ_SECONDS
    const discovery = await readConfig([config, file], {
      env,
      seconds: pageUrlSeconds,
      signal: stop.signal,
    })
    const found = projectAnswer(discovery.stdout)
    // `thumbjar run` starts from an empty out; its retry does not, so it keeps the first run's files.
    begin(outOf(found.root), dependencies.empties)
    if (!('page' in found)) {
      await failed(
        `PREP FAILED: find the device project of ${file} in ${config}: ${
          found.error ??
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
      `\n${paint(['bold'], 'thumbjar')}  ${file} ${paint(['dim'], '\u00b7')} ${found.keyboard} keyboard\n`,
    )
    const device = opened.device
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
      if (started.serial !== undefined) {
        // adb reads it, so every adb call from here on, the prep's and the tests' included, talks to this device.
        env.ANDROID_SERIAL = started.serial
      }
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
    const earlier = read(join(out, 'phases.log')).length
    // On a terminal the prep's own output, the diagnose dump and every adb line among it, goes to this file; the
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
    const prepareStarted = Date.now()
    const prepared = await execute(
      process.execPath,
      [
        command,
        'prepare',
        '--keyboard',
        found.keyboard,
        ...(found.layout === undefined ? [] : ['--layout', found.layout]),
        '--page-url',
        pageUrl,
        '--out-dir',
        out,
        '--booted',
        String(booted),
        ...(device.reused ? ['--reused'] : []),
      ],
      {
        env,
        killAfter: PREP_KILL_SECONDS,
        signal: stop.signal,
        stdout: prepareOutput,
        stderr: prepareErrors,
      },
    )
    if (prepared.status !== 0) {
      const reason = read(join(out, 'phases.log'))
        .subarray(earlier)
        .toString()
        .split('\n')
        .map((line) => /PREP FAILED: .*/.exec(line)?.[0])
        .filter((line) => line !== undefined)
        .at(-1)
      opened.failure =
        reason ?? `the preparation failed with status ${prepared.status}`
      if (reason) {
        timing(reason)
        // The prep logged it to `phases.log` and its own output, which a terminal no longer shows.
        say(pretty(reason))
      } else {
        // A prep that logged no reason, because it died or failed in a way it has no line for, still failed.
        say(
          item(
            'failed',
            `the preparation failed with status ${prepared.status}`,
          ),
        )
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
      if (prepared.status === 3) {
        timing('PREP DICTIONARY_NOT_LOADED')
      }
      await deviceCheck()
      return 1
    }
    const capture = spawn(
      process.execPath,
      [
        entry('run/logcat'),
        String(
          Number(seconds) +
            RUN_TEST_KILL_SECONDS +
            COMMAND_READ_SECONDS +
            COMMAND_KILL_SECONDS +
            DIAGNOSTICS_SECONDS +
            COMMAND_KILL_SECONDS,
        ),
        join(out, 'logcat.txt'),
      ],
      {detached: true, stdio: 'ignore', env},
    )
    capture.unref()
    const started: Recorder = {child: capture, exited: false}
    // Its group is cleaned up the moment it exits, while its pid cannot yet be another's, and never after: a recorder
    // that exits early, as one whose adb lost the device does, may have its pid taken by another process by the stop.
    capture.once('exit', () => {
      killGroup(capture.pid, 'SIGKILL')
      started.exited = true
    })
    recorder = started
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
          killAfter: RUN_TEST_KILL_SECONDS,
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
    }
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
        async (signal) => {
          for (const [name, ...args] of [
            ['logcat-crash.txt', 'logcat', '-d', '-b', 'crash'],
            [
              'chrome-exit-info.txt',
              'shell',
              'dumpsys',
              'activity',
              'exit-info',
              'com.android.chrome',
            ],
            ['final.png', 'exec-out', 'screencap', '-p'],
          ]) {
            writeFileSync(join(out, name!), '')
            const result = await execute('adb', args, {
              seconds: DIAGNOSTICS_SECONDS,
              killAfter: COMMAND_KILL_SECONDS,
              signal,
              stdout: (chunk) => appendFileSync(join(out, name!), chunk),
              stderr: (chunk) => process.stderr.write(chunk),
            })
            if (name === 'final.png' && result.status !== 0) {
              await log(`diagnostics after the tests rc=${result.status}`)
            }
          }
        },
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
    await Promise.all([server, recorder && stopRecorder(recorder)])
    removeAdb()
  }
}

/**
 * The logcat recorder, and whether it has exited, which its exit handler records once it has killed what was left of
 * its process group: from then on its pid is no longer its own, so nothing signals it.
 */
type Recorder = {child: ChildProcess; exited: boolean}

/**
 * Stops the logcat recorder and the `adb logcat` it runs, which share the recorder's process group, and waits for the
 * recorder to exit, for at most twice `KILL_GRACE_SECONDS`: SIGTERM, then SIGKILL once the first grace has passed. The
 * run stops it however its stages end, so neither outlives the run; its own bound is for a run that dies before this.
 * A recorder that has exited it leaves alone, as its exit handler killed the rest of its group as it exited.
 */
async function stopRecorder(recorder: Recorder): Promise<void> {
  const {child} = recorder
  // A recorder that never started has no process to stop or wait for.
  if (child.pid === undefined || recorder.exited) {
    return
  }
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
  })
  const graced = async (seconds: number) => {
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        exited.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(resolve, seconds * 1000, false)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  killGroup(child.pid, 'SIGTERM')
  if (!(await graced(KILL_GRACE_SECONDS))) {
    killGroup(child.pid, 'SIGKILL')
    await graced(KILL_GRACE_SECONDS)
  }
  // `adb` may outlive the recorder that SIGTERM ended at once; it is in the same group, and gets the SIGKILL the
  // recorder's exit handler sends. A recorder that outlived both graces has not exited, and its group gets it here.
  if (!recorder.exited) {
    killGroup(child.pid, 'SIGKILL')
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
        typeof fields.keyboard === 'string' &&
        typeof fields.page === 'string' &&
        typeof fields.file === 'string' &&
        Number.isSafeInteger(fields.seconds) &&
        (fields.seconds as number) > 0 &&
        root !== undefined
      ) {
        return {
          project: fields.project,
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
