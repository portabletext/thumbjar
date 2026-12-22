import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import {dirname, join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {stripVTControlCharacters} from 'node:util'
import {
  COMMAND_KILL_SECONDS,
  RUN_COMMAND_KILL_SECONDS,
  DIAGNOSTICS_SECONDS,
  RUN_SERVER_KILL_SECONDS,
  RUN_SERVER_START_SECONDS,
  RUN_DEADLINE_SECONDS,
} from '../device/budget.ts'
import {pageUrl as projectPageUrl} from '../device/page-url.ts'
import {accepts, httpReady} from '../prepare/http.ts'
import {
  Deadline,
  entry,
  execute as executeChild,
  termination,
  within,
} from '../process.ts'
import {VERDICT_INPUTS} from '../records.ts'
import {SESSION_FILE, writeSession} from '../session.ts'
import {serveTurns, type TurnServer} from '../turn.ts'
import type {RanOn} from '../verdict.ts'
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
import {acquire, LeaseBusy} from './lease.ts'
import {writeReport} from './report.ts'
import {
  item,
  onTerminal,
  paint,
  pretty,
  QUIET,
  shown,
  WAITING,
} from './terminal.ts'

/** The device kinds `--device` names, and the backend that drives each. */
const BACKENDS = {android, ios} as const

type DeviceKind = keyof typeof BACKENDS

/** What `thumbjar run`'s flags tell it, and the command it runs once the device is ready to type. */
export type RunOptions = (
  | {device: 'android'; form?: never}
  | {device: 'ios'; form?: 'phone' | 'tablet'}
) & {
  /** The keyboard tag to prepare, and its layout where the platform has one. */
  keyboard: string
  layout?: string
  /** The command the run starts once the device is ready, and waits for. */
  command: [string, ...string[]]
} & RunPage

/**
 * The page every case opens: a `page` file whose directory the run serves on `port`, or a `url` that `server`, a
 * shell command the run starts and stops, serves, or that answers already when there is no `server`.
 */
type RunPage =
  | {
      /** The page the run serves the directory of, absolute. */
      page: string
      port: string
      url?: never
      server?: never
    }
  | {url: string; server?: string; page?: never; port?: never}

/**
 * The page server a run starts, how it knows the server listens, and the one status the page must answer with,
 * any below 400 when there is none.
 */
type PageServer = {
  command: string
  args: string[]
  /** `banner`: the line `thumbjar serve` prints once it listens. `port`: the URL's port accepts a connection. */
  listens: {banner: string} | 'port'
}

/** The page `options` name: its URL, the server the run starts for it if any, and the status that is the page. */
function servedPage(
  options: RunPage,
  binary: string,
): {url: string; server: PageServer | undefined; status: number | undefined} {
  if (options.url === undefined) {
    const {page, port} = options
    return {
      url: projectPageUrl(page, port),
      server: {
        command: process.execPath,
        args: [binary, 'serve', dirname(page), '--port', port],
        listens: {banner: `Serving HTTP on 127.0.0.1 port ${port} `},
      },
      // The server answers 200 for a file it has and 404 for one it does not, so anything but 200 is no page.
      status: 200,
    }
  }
  return {
    url: options.url,
    server:
      options.server === undefined
        ? undefined
        : // Run as written, as a line typed into a shell in the working directory.
          {command: '/bin/sh', args: ['-c', options.server], listens: 'port'},
    status: undefined,
  }
}

/** The port of `url`, the scheme's default when it names none. */
function urlPort(url: string): string {
  const {port, protocol} = new URL(url)
  return port !== '' ? port : protocol === 'https:' ? '443' : '80'
}

/**
 * Prepares the device `options.device`'s backend picks, serves the directory of `options.page` or starts
 * `options.server` for `options.url`, then runs `options.command` with `THUMBJAR_SESSION` naming the device it
 * prepared. With `boot`, as `thumbjar run` passes it, that boots the `thumbjar` AVD or the `thumbjar` simulator when none is running, and the run closes
 * it however it ends, and the run empties the out directory before it writes anything, so it holds this run's
 * files only; a symlinked one it leaves as it is but for the records it reads its own verdict back from. Without
 * it, it runs on adb's default device and leaves the out directory as it found it.
 *
 * When the run booted the device itself and closed it, and the run failed as infrastructure by the backend's
 * `retryAfter`, it writes `RETRY` to `timing.txt`, moves the first run's files but `timing.txt`, `phases.log` and
 * `emulator.log` to `attempt-1` in the out directory, or its records alone where that directory is a symlink,
 * and runs once more on a freshly booted device, which adds to those three. Never after a command that failed on a reachable device, a device it did not boot, or a stop, and
 * never twice.
 *
 * An attempt of such a run whose {@link VERDICT_INPUTS} the emptying or that archive could not clear out of the
 * out directory runs no command: it logs `RECORDS NOT CLEARED`, naming each file left and why, and fails with 1,
 * touching nothing in the out directory or in what a symlinked one points at. The records are appended to, so a
 * command run over one would report an earlier invocation's or attempt's work as its own. Without `boot` the run
 * clears nothing and runs its command over whatever it found, as it always has.
 *
 * The whole command, the retry included, ends within `runSeconds`, `RUN_DEADLINE_SECONDS` unless given: once it passes,
 * the run stops the stage it is in as a signal would, logs `RUN TIMED OUT`, starts no retry and closes the device it
 * booted. A deadline that passes once the stages ended, while the run closes the device, is logged after the close,
 * once all the same. When it passes during the retry, or after a first run that failed as infrastructure but before
 * its retry, the line says the retry was cut short and why the first run failed.
 *
 * Returns the last command's own status, or 1 when a stage before it failed, the run was stopped or ran out of
 * time, even while it closed the device, or the device it booted could not be closed.
 */
export async function run(
  options: RunOptions,
  dependencies: Dependencies = {},
): Promise<number> {
  const stop = termination()
  const runSeconds = dependencies.runSeconds ?? RUN_DEADLINE_SECONDS
  const deadline = setTimeout(
    () => stop.abort(new RunTimedOut(runSeconds)),
    runSeconds * 1000,
  )
  const opened: {out?: string} = {}
  // Held from before the device is chosen until the run is over, so no other run clears or writes this out meanwhile.
  let lease: {release: () => void} | undefined
  try {
    try {
      lease = holdOut()
    } catch (error) {
      if (error instanceof LeaseBusy) {
        process.stderr.write(busyOut(outOf(), error))
        return 1
      }
      throw error
    }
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
    // The records the archive before the retry could not move, which the retry names if they are still there.
    let notCleared: NotCleared[] = []
    for (;;) {
      attempt = await once(
        options,
        dependencies,
        stop,
        opened,
        !retried,
        firstFailure,
        notCleared,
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
                    withCommandLog(attempt.failure, COMMAND_LOG),
                  )
                : `${late.message}, ${during}`,
          )
        }
        break
      }
      retried = true
      attempt.note(retry.line)
      appendFileSync(join(retry.out, 'timing.txt'), 'RETRY\n')
      const archived = keepFirstAttempt(retry.out)
      notCleared = archived.left
      attempt.note(archived.line)
      // The first run's output stays only where the move took it; one left in place the retry overwrites.
      const log = join(FIRST_ATTEMPT, COMMAND_LOG)
      firstFailure = withCommandLog(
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
    lease?.release()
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

/**
 * Takes the lease on the directory `out` is, whichever path names it, and creates it as the attempt would. The
 * directory's device and inode name it, so a symlink or another working directory that reaches it contends for the
 * same lease, while `out` itself stays as written for the cleanup that treats a symlinked one differently.
 */
function holdOut() {
  const out = outOf()
  mkdirSync(out, {recursive: true})
  const {dev, ino} = statSync(out, {bigint: true})
  return acquire(`out-${dev}-${ino}`)
}

/** What `thumbjar run` says on stderr, and all it does, when another run holds `out`. */
function busyOut(out: string, busy: LeaseBusy) {
  const who =
    busy.pid === undefined
      ? 'a process that cannot be identified'
      : `another process (PID ${busy.pid})`
  return (
    `thumbjar run: ${out} is in use by ${who}. This run did not start and changed nothing there.\n` +
    `Check which run is using the directory and wait for it to finish before trying again. Do not use files in ${out} as results of this run.\n`
  )
}

/** What a caller of `run` can replace, which only its tests do, apart from `boot`. */
type Dependencies = {
  pageUrlSeconds?: number
  /** How long a `--server` command gets before its port takes a connection, `RUN_SERVER_START_SECONDS` unless given. */
  serverStartSeconds?: number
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
 * Everything the command wrote, both its streams. The name is the one 1.2.1 released, when the command was
 * always Vitest, and a reader of an earlier out directory still looks for it under it.
 */
const COMMAND_LOG = 'vitest.log'

/**
 * Vitest's heading for a failure: `FAIL`, the project's name when it has one, `|en|` off a terminal, then the test
 * file's path, followed by ` > ` and the test's name, or by ` [ ` and the path again for a file that did not load.
 * A command of another runner writes none, and its account is then its status alone.
 */
const FAIL_HEADING =
  /^FAIL\s+(?:\|[^|]+\|\s+|\S+\s+)?\S+\.[cm]?[jt]sx?(?:\s+[>[]\s|$)/

/** How many of Vitest's `FAIL` headings the account of a failed command names, and how long each may be. */
const FAILURES_NAMED = 3
const FAILURE_CHARACTERS = 200

/**
 * Why a command that exited with `status` failed, in the words the run printed: its `tests rc` line, then the
 * first of Vitest's `FAIL` headings in `output`, which name the failing tests, or the file when it did not load,
 * each cut short if long. The rest is in {@link COMMAND_LOG}, which `withCommandLog` points to.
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
 * `failure`, why an attempt failed, with where the command's whole output is, `log` in out, when that is why:
 * the account names only a few failures, and the log may say what the reporter did not.
 */
function withCommandLog(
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
 * A verdict input an attempt could not clear out of `out`, and why: the error the removal or the move failed with.
 * {@link staleRecords} names it in the line the run fails with rather than letting the next command append to it.
 */
type NotCleared = {file: string; error: string}

/**
 * Moves everything the first run wrote to `out`, but the combined `timing.txt`, `phases.log` and `emulator.log`, into
 * `out/attempt-1`, so the retry starts with none of the first run's other files and overwrites none of them. Answers
 * the line that says where they went and which stayed where they are, with the {@link VERDICT_INPUTS} it could not
 * move and why, which the retry then refuses to run its command over. Under an `out` that is a symlink it moves those
 * inputs alone, as `empty` removes those alone, since everything else it points at may be files that are not this
 * run's, while those three the retry reads back as its own. A failure to make or read the archive leaves every file
 * in place, as a failed move leaves its own.
 */
function keepFirstAttempt(out: string): {line: string; left: NotCleared[]} {
  const kept = join(out, FIRST_ATTEMPT)
  let names: string[]
  const linked = lstatSync(out).isSymbolicLink()
  const keptLink = linked ? linkRefusal(kept) : undefined
  if (keptLink !== undefined) {
    // Moving into it would write through the link, so every record stays, and the line they fail with names it.
    const why = `${kept} ${keptLink.error}`
    return {
      line: `first run's files not moved (${kept} ${keptLink.error}), so they stay among the retry's`,
      left: VERDICT_INPUTS.filter((name) => present(join(out, name))).map(
        (name) => ({file: join(out, name), error: why}),
      ),
    }
  }
  try {
    mkdirSync(kept, {recursive: true})
    names = linked ? VERDICT_INPUTS : readdirSync(out)
  } catch (error) {
    return {
      line: `first run's files not moved to ${kept} (${String(error)}), so they stay among the retry's`,
      // The archive was never made, so every input still in out is there for that one reason.
      left: VERDICT_INPUTS.filter((name) => present(join(out, name))).map(
        (name) => ({file: join(out, name), error: String(error)}),
      ),
    }
  }
  const left: string[] = []
  const records: NotCleared[] = []
  for (const name of names) {
    if (!COMBINED.has(name) && name !== FIRST_ATTEMPT) {
      const refused = linked ? linkRefusal(join(out, name)) : undefined
      if (refused !== undefined) {
        left.push(name)
        if (VERDICT_INPUTS.includes(name)) {
          records.push(refused)
        }
        continue
      }
      try {
        renameSync(join(out, name), join(kept, name))
      } catch (error) {
        // Under a symlink the records are the ones this run wrote, and one it never wrote is none to move.
        if (!linked || present(join(out, name))) {
          left.push(name)
          if (VERDICT_INPUTS.includes(name)) {
            records.push({file: join(out, name), error: String(error)})
          }
        }
      }
    }
  }
  const moved = linked
    ? `first run's records moved to ${kept}, and out is a symlink, so the rest of the first run's files stay in it and the retry may overwrite them`
    : `first run's files moved to ${kept}`
  return {
    line: `${moved}${left.length === 0 ? '' : `, but for ${left.join(', ')}, which stay among the retry's`}`,
    left: records,
  }
}

/**
 * The line an attempt that owns the records fails with when a {@link VERDICT_INPUTS} file is still in `out` as its
 * command is about to run, or `undefined` when none is. `left` says why each one is there, as the emptying or the
 * archive before this attempt found. The records are appended to, not written over, so one left behind would be
 * read back as this attempt's own: the attempt runs no command rather than report an earlier invocation's or
 * attempt's work as its own.
 */
function staleRecords(out: string, left: NotCleared[]): string | undefined {
  const why = new Map(left.map(({file, error}) => [file, error]))
  const stale = VERDICT_INPUTS.map((name) => join(out, name)).filter(present)
  if (stale.length === 0) {
    return undefined
  }
  const named = stale
    .map((file) => {
      const error = why.get(file)
      return error === undefined ? file : `${file} (${error})`
    })
    .join(', ')
  return `RECORDS NOT CLEARED: ${named}. The command appends to the records, so it did not run: its verdict would have held another run's work as this run's.`
}

/** Whether `file` is an entry of its directory, a link to nothing included, which `existsSync` follows and misses. */
function present(file: string): boolean {
  try {
    lstatSync(file)
    return true
  } catch {
    return false
  }
}

/**
 * Why `run` may not remove or move `file` under a symlinked `out`, or `undefined` when it may: `lstat` shows a
 * symlink, which it never follows, removes or moves, since where it leads is not this run's. A missing entry is
 * for the caller's own removal or move to deal with.
 */
function linkRefusal(file: string): NotCleared | undefined {
  try {
    return lstatSync(file).isSymbolicLink()
      ? {
          file,
          error:
            'is a symlink, which a run under a symlinked out does not follow',
        }
      : undefined
  } catch {
    return undefined
  }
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
  /** The backend's retry rule, which `--device` names. */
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
 * `notCleared` is what the archive before a retry could not move, which says why a record still in the out
 * directory is there.
 */
async function once(
  options: RunOptions,
  dependencies: Dependencies,
  stop: ReturnType<typeof termination>,
  opened: {out?: string},
  empties: boolean,
  firstFailure: string | undefined,
  notCleared: NotCleared[],
): Promise<Attempt> {
  const current: Opened = {firstFailure}
  let result: {status: number} | {error: unknown}
  try {
    result = {
      status: await stages(
        options,
        {
          ...dependencies,
          empties: empties && (dependencies.boot ?? false),
          notCleared,
        },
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
  /** The backend's retry rule, which `--device` names. */
  retryAfter?: Backend['retryAfter']
  /** Why the first run failed, in the retry. */
  firstFailure?: string | undefined
  /** Set once the stages have logged that the deadline stopped them. */
  timedOut?: boolean
}

async function stages(
  options: RunOptions,
  dependencies: Dependencies & {
    /** Empty the out directory before writing to it, as the first attempt of a `thumbjar run` does. */
    empties: boolean
    /** The records an archive before this attempt could not move, with why each stayed. */
    notCleared: NotCleared[]
  },
  stop: ReturnType<typeof termination>,
  opened: Opened,
): Promise<number> {
  const {device: deviceKind, keyboard, layout, command} = options
  const selection =
    options.device === 'ios' ? {form: options.form ?? 'phone'} : {}
  const env = runEnvironment(options.port ?? urlPort(options.url))
  const execute: typeof executeChild = (command, args, options) =>
    executeChild(command, args, {env, ...options})
  const serverStop = new AbortController()
  const binary = entry('bin')
  const terminal = onTerminal()
  let booted = epoch()
  let out = ''
  // Every {@link VERDICT_INPUTS} file this attempt could not clear out of `out`, with why: what an archive
  // before it left, and what its own emptying left. The gate before the command reads them.
  let notCleared = dependencies.notCleared
  // Whether this attempt has reported, so a stop after the normal path's report never reports again.
  let reported = false
  // What the prepared device runs, which the report puts on every entry of this attempt.
  let ranOn: RanOn | undefined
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
    if (empties) {
      const emptied = empty(out)
      notCleared = [...notCleared, ...emptied.left]
      if (!emptied.emptied) {
        phase(
          `out is a symlink, so only this run's records go: ${VERDICT_INPUTS.join(', ')}`,
        )
      }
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
    // Records the emptying or the archive could not clear are an earlier invocation's or attempt's, so no
    // verdict or summary is built from them, whichever way this attempt ends.
    if (notCleared.length > 0) {
      return
    }
    try {
      const summary = writeReport({
        out,
        status,
        platform: deviceKind,
        ...(ranOn === undefined ? {} : {ranOn}),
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
  let serverExit: string | undefined
  const kept: Background[] = []
  let removeAdb = () => {}
  // The device's turn among the worker processes of the command, served from the command's start to its
  // end. Only this run hands it out, so the turn ends with the command whatever a worker does with it.
  let turns: TurnServer | undefined
  // The command as a reader of the account knows it, which `--` separated from the run's own flags.
  const shownCommand = command.join(' ')
  /**
   * Starts `pageServer` with its output in `http.log` and waits until it listens, the server ending first or the
   * run being stopped. A server on the URL's port must then also answer the page, with `status` as `httpReady`
   * takes it, and ending first fails that wait too. Answers why it failed, or `undefined` once it is ready. It runs
   * until the attempt ends.
   */
  const startServer = async (
    pageServer: PageServer,
    url: string,
    status: number | undefined,
  ): Promise<string | undefined> => {
    const startSeconds =
      dependencies.serverStartSeconds ?? RUN_SERVER_START_SECONDS
    const ended = new AbortController()
    const {listens} = pageServer
    const httpOutput = (chunk: Buffer) =>
      appendFileSync(join(out, 'http.log'), chunk)
    writeFileSync(join(out, 'http.log'), '')
    // The server's own line, which a chunk may split, says it is listening; the page is asked for only after it.
    const listening = Promise.withResolvers<boolean>()
    let settled = false
    void listening.promise.then(() => {
      settled = true
    })
    let said = ''
    server = execute(pageServer.command, pageServer.args, {
      killAfter: RUN_SERVER_KILL_SECONDS,
      signal: AbortSignal.any([stop.signal, serverStop.signal]),
      stdout: (chunk) => {
        httpOutput(chunk)
        if (listens !== 'port') {
          said += chunk.toString()
          if (said.includes(listens.banner)) {
            listening.resolve(true)
          }
        }
      },
      stderr: httpOutput,
    })
      .then((result) => {
        serverExit = `exited with status ${result.status}`
      })
      .catch(() => {
        // Only a stop rejects it; the run's own stop is reported as the stop, not as the server's.
        if (!stop.signal.aborted) {
          serverExit = 'stopped'
        }
      })
      .finally(() => {
        ended.abort()
        listening.resolve(false)
      })
    let timedOut = false
    if (listens === 'port') {
      // A dev server prints nothing thumbjar can rely on, so it listens once its port takes a connection.
      const started = Date.now()
      void (async () => {
        while (!settled) {
          if (await accepts(url, stop.signal)) {
            listening.resolve(true)
            return
          }
          if (Date.now() - started >= startSeconds * 1000) {
            timedOut = true
            listening.resolve(false)
            return
          }
          await delay(250, undefined, {signal: stop.signal})
        }
      })().catch(() => {})
    }
    const stopped = Promise.withResolvers<never>()
    const onStop = () => stopped.reject(stop.signal.reason)
    stop.signal.addEventListener('abort', onStop, {once: true})
    if (stop.signal.aborted) {
      onStop()
    }
    let isListening: boolean
    try {
      isListening = await Promise.race([listening.promise, stopped.promise])
    } finally {
      stop.signal.removeEventListener('abort', onStop)
      // Settled before anyone awaits it when the race was won by the listening line.
      stopped.promise.catch(() => {})
    }
    const exitedBefore = () =>
      `PREP FAILED: the page server ${serverExit} before ${url} answered, see http.log`
    if (isListening) {
      if (listens !== 'port') {
        return undefined
      }
      // The port takes a connection, which a server that then fails to start may have done: its exit still ends the
      // wait for the page.
      let ready = false
      try {
        ready = await httpReady(
          url,
          AbortSignal.any([stop.signal, ended.signal]),
          status === undefined ? {} : {status},
        )
      } catch (error) {
        if (stop.signal.aborted || !ended.signal.aborted) {
          throw error
        }
      }
      if (ready) {
        return undefined
      }
      return ended.signal.aborted
        ? exitedBefore()
        : `PREP FAILED: no test page at ${url}, see http.log`
    }
    if (listens !== 'port') {
      return 'PREP FAILED: the page server stopped before it listened, see http.log'
    }
    if (timedOut) {
      return `PREP FAILED: nothing answered at ${url} within ${startSeconds}s of starting the page server, see http.log`
    }
    return exitedBefore()
  }
  try {
    // `--device` decides which backend drives the stages, and how the run reads its own `timing.txt`.
    const backend: Backend = {
      ...BACKENDS[deviceKind],
      ...dependencies.backends?.[deviceKind],
    }
    opened.retryAfter = backend.retryAfter
    opened.device = await backend.choose({
      boot: dependencies.boot ?? false,
      ...selection,
      signal: stop.signal,
      keyboard,
      execute,
    })
    if (opened.device.adb !== undefined) {
      // Every stage calls adb by name, so they run the one the device was chosen with.
      const adb = withAdb(opened.device.adb, env.PATH)
      env.PATH = adb.path
      removeAdb = adb.remove
    }
    // `thumbjar run` starts from an empty out; its retry does not, so it keeps the first run's files.
    begin(outOf(), dependencies.empties)
    // The head of the terminal's account, printed once the run knows what it is about to run.
    say(
      `\n${paint(['bold'], 'thumbjar')}  ${shownCommand} ${paint(['dim'], '·')} ${keyboard} keyboard\n`,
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
    const served = servedPage(options, binary)
    const pageUrl = served.url
    await log('http server', QUIET)
    if (served.server !== undefined) {
      // A server the run starts must be the one the device reaches: with something else already answering at the
      // URL, a server that failed to listen there would go unnoticed and the run would test the other one.
      if (
        served.server.listens === 'port' &&
        (await accepts(pageUrl, stop.signal))
      ) {
        await failed(
          `PREP FAILED: something already answers at ${pageUrl}, and --server starts its own server there: stop the one that answers, or leave out --server to test it`,
        )
        skipped()
        return 1
      }
      const failure = await startServer(served.server, pageUrl, served.status)
      if (failure !== undefined) {
        await failed(failure)
        skipped()
        return 1
      }
    }
    if (
      served.server?.listens !== 'port' &&
      !(await httpReady(
        pageUrl,
        stop.signal,
        served.status === undefined ? {} : {status: served.status},
      ))
    ) {
      await failed(
        `PREP FAILED: no test page at ${pageUrl}${served.server === undefined ? '' : ', see http.log'}`,
      )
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
    if (serverExit !== undefined) {
      await failed(
        `PREP FAILED: the page server ${serverExit} while the device started, see http.log`,
      )
      skipped()
      return 1
    }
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
      say(item('active', `preparing device for ${keyboard}`, shown(prepareLog)))
    }
    const context: StageContext = {
      out,
      keyboard,
      ...(layout === undefined ? {} : {layout}),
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
      // A device still there after a failed command explains nothing; one that is lost or unreadable explains it.
      await log(`device check: ${text}`, ...(ok ? [QUIET] : []))
    }
    const prepareStarted = Date.now()
    const prepared = await backend.prepare(context)
    ranOn = prepared.ranOn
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
    // The log the recorder keeps covers the command and the diagnostics after it. The command has no cap of
    // its own, so the run's whole deadline is the bound, which outlasts every stage still to come.
    backend.record?.(context, dependencies.runSeconds ?? RUN_DEADLINE_SECONDS)
    // One device, one driver: the workers of the command take turns here, and the run arbitrates because it
    // outlives every one of them. A worker that dies closes its connection and the turn passes on.
    turns = await serveTurns()
    // The device is ready to type, so the command the run starts can open it. Every stage after this one
    // runs with `THUMBJAR_SESSION` naming the file, which `openJar` reads in place of a runner's config.
    const sessionFile = join(out, SESSION_FILE)
    writeSession(sessionFile, {
      device: deviceKind,
      ...selection,
      keyboard,
      ...(layout === undefined ? {} : {layout}),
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
            ...(env.THUMBJAR_IOS_WDA_PATH === undefined
              ? {}
              : {wdaPath: env.THUMBJAR_IOS_WDA_PATH}),
            appiumUrl: APPIUM_URL,
          }),
    })
    env.THUMBJAR_SESSION = sessionFile
    // Appended under the line that announced the stage, never over it: the run owns no row it has written,
    // and anything else that printed while the prep ran stays where the reader saw it.
    say(
      item(
        'done',
        `device prepared for ${keyboard}`,
        `${Math.round((Date.now() - prepareStarted) / 1000)}s`,
      ),
    )
    // The command appends to the records, so an attempt that owns them runs only over an out directory
    // holding none of another invocation's or attempt's: one the emptying or the archive could not clear
    // fails the attempt here, with nothing in out or in what a symlinked one points at touched. Without
    // `boot` the run clears nothing and leaves the directory as it found it, records and all.
    const stale =
      dependencies.boot === true ? staleRecords(out, notCleared) : undefined
    if (stale !== undefined) {
      await failed(stale)
      skipped()
      return 1
    }
    await log(`command start, ${shownCommand}`, QUIET)
    // The command's own output follows, on a terminal as everywhere else.
    say(item('active', 'running the command', shownCommand))
    say('')
    appendFileSync(join(out, COMMAND_LOG), '')
    const commandOutput = (chunk: Buffer) => {
      appendFileSync(join(out, COMMAND_LOG), chunk)
      process.stdout.write(chunk)
    }
    // The command has no cap of its own: the run's whole deadline bounds it, and the stop that deadline
    // raises reaches it through `signal` as a Ctrl-C does.
    let tests = {status: 1}
    try {
      tests = await execute(command[0], command.slice(1), {
        killAfter: RUN_COMMAND_KILL_SECONDS,
        signal: stop.signal,
        stdout: commandOutput,
        stderr: commandOutput,
      })
    } catch (error) {
      stop.signal.throwIfAborted()
      commandOutput(
        Buffer.from(
          `Unable to start ${command[0]}: ${error instanceof Error ? error.message : String(error)}\n`,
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
        read(join(out, COMMAND_LOG)).toString(),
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
        // Stopped before the device choice reached `begin`. Empties as the run that got there would have, so
        // an interrupted run leaves no more of an earlier run's files than it does.
        begin(outOf(), dependencies.empties)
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

/** The environment `thumbjar run` on `port` gives the command and every stage around it. */
function runEnvironment(port: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    THUMBJAR_RUN_CHECK: entry('run/check'),
    THUMBJAR_PAGE_PORT: port,
  }
}

/**
 * Removes everything in `directory`, keeping the directory itself, which may be open in a file browser. A child that
 * is a symlink goes as the link it is, leaving what it points at. Answers whether it emptied, and which
 * {@link VERDICT_INPUTS} it had to leave with why: a `directory` that is itself a symlink it only removes those
 * inputs from, since everything else it points at may be files that are not this run's, while those three this run
 * reads back as its own and so must be its own.
 */
function empty(directory: string): {emptied: boolean; left: NotCleared[]} {
  if (lstatSync(directory).isSymbolicLink()) {
    return {emptied: false, left: removeVerdictInputs(directory)}
  }
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    rmSync(
      join(directory, entry.name),
      // Never recursive through a link: the walk would delete the target's files, not the link.
      entry.isSymbolicLink() ? {force: true} : {recursive: true, force: true},
    )
  }
  return {emptied: true, left: []}
}

/**
 * Removes the records of `directory` an earlier invocation left, each as the file it is, and leaves one that is a
 * symlink, which {@link linkRefusal} names. Answers the ones that would not go with why. The attempt
 * runs no command over a record it could not remove, since its command would append to it.
 */
function removeVerdictInputs(directory: string): NotCleared[] {
  const left: NotCleared[] = []
  for (const name of VERDICT_INPUTS) {
    const refused = linkRefusal(join(directory, name))
    if (refused !== undefined) {
      left.push(refused)
      continue
    }
    try {
      rmSync(join(directory, name), {force: true})
    } catch (error) {
      left.push({file: join(directory, name), error: String(error)})
    }
  }
  return left
}

/** `out` under the working directory, which is where `thumbjar run` writes everything of a run. */
function outOf() {
  return join(process.cwd(), 'out')
}

function epoch() {
  return Math.floor(Date.now() / 1000)
}

function read(file: string): Buffer {
  try {
    return readFileSync(file)
  } catch {
    return Buffer.alloc(0)
  }
}
