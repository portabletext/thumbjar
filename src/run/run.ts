import {spawn} from 'node:child_process'
import {
  appendFileSync,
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
import {styleText} from 'node:util'
import {
  COMMAND_READ_SECONDS,
  COMMAND_KILL_SECONDS,
  PAGE_URL_READ_SECONDS,
  RUN_TEST_KILL_SECONDS,
  PREP_KILL_SECONDS,
  DIAGNOSTICS_SECONDS,
  RUN_SERVER_KILL_SECONDS,
} from '../device/budget.ts'
import {pageUrl as projectPageUrl} from '../device/page-url.ts'
import {
  Deadline,
  entry,
  execute as executeChild,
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
 * emulator never booted, adb lost it, or Gboard's Japanese setup failed or its dictionary never loaded, it writes
 * `RETRY` to `timing.txt`, moves the first run's files but `timing.txt`, `phases.log` and `emulator.log` to
 * `attempt-1` in the out directory, and runs once more on a freshly booted emulator, which adds to those three. Never
 * after a test failure on a reachable device, a device it did not boot, or a stop, and never twice.
 *
 * Returns the last run's test stage status, or 1 when a stage before it failed, the run was stopped, even while it
 * closed the emulator, or the emulator it booted could not be closed.
 */
export async function run(
  options: {
    file: string
    config: string
    port: string
  },
  dependencies: {
    pageUrlSeconds?: number
    boot?: boolean
    chooseDevice?: typeof chooseDevice
  } = {},
): Promise<number> {
  const stop = termination()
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
    for (;;) {
      attempt = await once(options, dependencies, stop, opened, !retried)
      const retry =
        !retried && 'status' in attempt.result && attempt.status !== 0
          ? retryOf(attempt)
          : undefined
      if (retry === undefined) {
        break
      }
      retried = true
      attempt.note(retry.line)
      appendFileSync(join(retry.out, 'timing.txt'), 'RETRY\n')
      attempt.note(keepFirstAttempt(retry.out))
    }
    if ('error' in attempt.result) {
      // An exception ends the run too, and the error the CLI prints is not the detail the out directory holds.
      locate()
      throw attempt.result.error
    }
    locate()
    return attempt.status
  } finally {
    stop.dispose()
  }

  /**
   * The line that starts the retry after `attempt`, or `undefined` when it gets none: only an emulator this run spawned
   * and then closed, in a run nobody stopped, that failed as infrastructure by its `timing.txt`.
   */
  function retryOf(attempt: Attempt): {line: string; out: string} | undefined {
    const {out} = attempt
    if (
      stop.signal.aborted ||
      attempt.closed?.closed !== true ||
      out === undefined
    ) {
      return undefined
    }
    const decision = retryAfter(read(join(out, 'timing.txt')).toString())
    return decision.retry ? {line: decision.line, out} : undefined
  }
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
): Promise<Attempt> {
  const current: {
    device?: Device
    note?: (line: string) => void
    out?: string
  } = {}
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
  return {result, status, closed, out: current.out, note}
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
    /^(PREP FAILED|DEVICE NOT CLOSED)/.test(message) ||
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
  opened: {device?: Device; note?: (line: string) => void; out?: string},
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
      await log(
        `PREP FAILED: find the device project of ${file} in ${config}: ${
          found.error ??
          (discovery.status === 124 || discovery.status === 137
            ? `Vitest did not resolve the config within ${pageUrlSeconds} seconds`
            : `the reader exited with status ${discovery.status} and no answer`)
        }`,
      )
      skipped()
      return 1
    }
    const cap = await execute(
      process.execPath,
      [entry('run/cap'), found.file],
      {
        seconds: COMMAND_READ_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal: stop.signal,
        stderr: (chunk) => process.stderr.write(chunk),
      },
    )
    const seconds = cap.stdout.trimEnd()
    if (!/^\d+$/.test(seconds)) {
      await log(`PREP FAILED: read the test stage timeout for ${file}`)
      skipped()
      return 1
    }
    // The head of the terminal's account, printed once the run knows what it is about to run.
    say(
      `\n${paint(['bold'], 'thumbjar')}  ${file} ${paint(['dim'], '\u00b7')} ${found.keyboard} keyboard\n`,
    )
    const device = opened.device
    for (const note of device.notes) {
      await log(note)
    }
    if (device.error !== undefined) {
      await log(`PREP FAILED: ${device.error}`)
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
      await log(`PREP FAILED: ${error.message}`)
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
        '--page-url',
        pageUrl,
        '--out-dir',
        out,
        '--booted',
        String(booted),
        ...(device.reused ? ['--reused'] : []),
      ],
      {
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
          entry('run/tests'),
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
      return 1
    }
    throw error
  } finally {
    serverStop.abort()
    await server
    removeAdb()
  }
}

/**
 * The directory `thumbjar run` with this config writes to, `out` under the Vitest root, for the Android action's
 * steps that read the run's `timing.txt` and upload its diagnostics. Resolves the config as the run on `port` does,
 * in the same environment, so a config that does not resolve gives the working directory's `out`, where the run then
 * writes too.
 */
export async function outDirectory(
  config: string,
  port: string,
): Promise<string> {
  const stop = termination()
  try {
    const read = await readConfig([config], {
      env: runEnvironment(port),
      seconds: PAGE_URL_READ_SECONDS,
      signal: stop.signal,
    })
    return outOf(projectAnswer(read.stdout).root)
  } finally {
    stop.dispose()
  }
}

/**
 * The environment `thumbjar run` on `port` gives its children, the config reader among them, so the steps that look
 * for its `out` read the config as it did.
 */
function runEnvironment(port: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    THUMBJAR_RUN_CAP: entry('run/cap'),
    THUMBJAR_RUN_CHECK: entry('run/check'),
    THUMBJAR_PAGE_PORT: port,
  }
}

/** The Vitest config reader, `run/project`, on `args`: the config, then the file to find the project of, if any. */
function readConfig(
  args: string[],
  options: {env: NodeJS.ProcessEnv; seconds: number; signal: AbortSignal},
) {
  return executeChild(
    process.execPath,
    [entry('run/project'), process.cwd(), ...args],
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
      page: string
      file: string
      root: string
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
        root !== undefined
      ) {
        return {
          project: fields.project,
          keyboard: fields.keyboard,
          page: fields.page,
          file: fields.file,
          root,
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
