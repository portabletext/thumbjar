// What a failed iOS preparation leaves behind on the simulator it failed on, before the run shuts that simulator
// down. A prep failure used to leave the out directory with no picture of the device and nothing of the device's
// own log, so "the remote debugger did not return any connected web applications" could be read as neither Safari
// never launching nor Safari launching without registering with `webinspectord`. These three captures give the
// artifacts something to read that apart by: the screen, which processes the simulator had, and what Safari, its
// web content and the inspector said while the preparation ran. All three are taken after the failure, and after
// the attach's own session is closed, so they describe the simulator the failure left rather than the attach: an
// absent process or log event is a hint about it, not proof of what the preparation failed for.

import {appendFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {COMMAND_KILL_SECONDS, DIAGNOSTICS_SECONDS} from '../../device/budget.ts'
import {within} from '../../process.ts'
import type {StageContext} from '../backend.ts'
import {XCRUN} from './simctl.ts'

/**
 * The processes the simulator's log is asked about: Safari itself, the web content process behind the page, and
 * `webinspectord`, the daemon a debuggable Safari registers with and the remote debugger reads its applications
 * from. A session that attaches logs all three; the failure this capture is for logs some subset of them.
 */
const LOG_PREDICATE =
  'process == "webinspectord" OR process == "MobileSafari" OR process == "com.apple.WebKit.WebContent"'

/** The screen as the preparation left it, before the run shuts this simulator down. */
const SCREENSHOT = 'prep-failure.png'
/** Which processes the simulator had, which says whether Safari was up at all. */
const PROCESSES = 'prep-processes.txt'
/** The simulator's own log for the window the preparation ran in. */
const LOG = 'prep-log.ndjson'
/** How each capture above ended, so a capture that failed is a line here rather than a missing file. */
const NOTES = 'prep-diagnostics.txt'

/**
 * Collects the diagnostics a failed preparation leaves in `context.out`, which the run's artifact upload already
 * takes whole, and answers one note per capture for the stage to log.
 *
 * `since` is when the preparation started, in milliseconds: `log stream` dies on a GitHub runner, so the log is
 * read back with `log show --start` once the failure is known, and the window has to be marked before the stages
 * run rather than found afterwards.
 *
 * Every capture is best effort, and the three share the deadline the diagnostics after the tests get. One that
 * fails, or that the deadline or the run's stop cut off, is a line in `prep-diagnostics.txt` and in the note it
 * answers with, and none of them rejects: the preparation already has its reason, and nothing here replaces it.
 */
export async function prepDiagnostics(
  context: StageContext,
  udid: string,
  since: number,
): Promise<string[]> {
  // The three share one deadline, as the diagnostics after the tests do. None of them rejects, so the deadline
  // and the run's stop reach them as a capture's own `not captured` line rather than as a thrown preparation.
  const notes = await within(
    DIAGNOSTICS_SECONDS,
    COMMAND_KILL_SECONDS,
    context.signal,
    (signal) =>
      Promise.all([
        captured(SCREENSHOT, () =>
          context.execute(
            XCRUN,
            ['simctl', 'io', udid, 'screenshot', join(context.out, SCREENSHOT)],
            bounds(signal),
          ),
        ),
        // The running processes, not `simctl listapps`: the open question is whether Safari was up when the
        // remote debugger looked for it, and only a process list answers that.
        captured(PROCESSES, () =>
          intoFile(context, signal, PROCESSES, [
            'simctl',
            'spawn',
            udid,
            'launchctl',
            'list',
          ]),
        ),
        captured(LOG, (output) =>
          intoFile(
            context,
            signal,
            LOG,
            [
              'simctl',
              'spawn',
              udid,
              'log',
              'show',
              '--start',
              logStart(since),
              '--style',
              'ndjson',
              '--info',
              '--debug',
              '--predicate',
              LOG_PREDICATE,
            ],
            output,
          ),
        ),
      ]),
  )
  try {
    writeFileSync(join(context.out, NOTES), `${notes.join('\n')}\n`)
  } catch {
    // The out directory took none of it, which the notes the stage logs still say.
  }
  return notes
}

/** What each capture gets: the bound the diagnostics after the tests get, under the deadline the three share. */
function bounds(signal: AbortSignal) {
  return {
    seconds: DIAGNOSTICS_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    signal,
  }
}

/**
 * Runs `capture` and answers the line that says how it ended: `<file> ok`, the status it exited with, or the
 * error it threw, which a capture the shared deadline or the run's stop cut off throws too. Every line ends in
 * `(elapsed <s>)`, the log's also in `, first output <s>` or `, no output`. Both are timed from before the child
 * starts, so they include its start and the other two captures running beside it.
 */
async function captured(
  file: string,
  capture: (output: () => void) => Promise<{status: number; stderr: string}>,
): Promise<string> {
  const started = performance.now()
  const elapsed = () => `${((performance.now() - started) / 1000).toFixed(3)}s`
  let first: string | undefined
  let outcome: string
  try {
    const {status, stderr} = await capture(() => {
      first ??= `first output ${elapsed()}`
    })
    const said = stderr.trim().split('\n')[0] ?? ''
    outcome =
      status === 0 ? 'ok' : `rc=${status}${said === '' ? '' : `: ${said}`}`
  } catch (error) {
    outcome = `not captured: ${error instanceof Error ? error.message : String(error)}`
  }
  const output = file === LOG ? `, ${first ?? 'no output'}` : ''
  return `${file} ${outcome} (elapsed ${elapsed()}${output})`
}

/**
 * Runs `xcrun` with `args` and writes what it prints to `file` in the out directory. The output is not collected
 * in memory as well: a simulator log of the whole preparation window is larger than anything else the run holds.
 * Its stderr is kept out of that file, so a complaint from `log show` does not land among the log's own lines.
 *
 * The writing happens on the child's output, which no caller is inside of: an out directory that fills while the
 * child prints would otherwise throw where nothing catches it and end the whole run, before the preparation has
 * returned its reason and before the run shuts the simulator down. The first write that fails is kept, no later
 * chunk is written, and the capture answers with that error once the child is done, as a failed capture.
 */
async function intoFile(
  context: StageContext,
  signal: AbortSignal,
  file: string,
  args: string[],
  output?: () => void,
): Promise<{status: number; stderr: string}> {
  const path = join(context.out, file)
  writeFileSync(path, '')
  const said: string[] = []
  let unwritten: unknown
  const {status} = await context.execute(XCRUN, args, {
    ...bounds(signal),
    collect: false,
    stdout: (chunk) => {
      output?.()
      if (unwritten !== undefined) {
        return
      }
      try {
        appendFileSync(path, chunk)
      } catch (error) {
        unwritten = error
      }
    },
    stderr: (chunk) => said.push(chunk.toString()),
  })
  if (unwritten !== undefined) {
    throw unwritten
  }
  return {status, stderr: said.join('')}
}

/**
 * `since` as `log show --start` wants it: `YYYY-mm-dd HH:MM:SS+0000`. The offset is written out and the parts are
 * read in UTC, so the window is the one the preparation ran in whatever time zone the runner keeps.
 */
function logStart(since: number): string {
  const at = new Date(since)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}+0000`
}

// Diagnostic run only. Read simulator events after the test, before simulator shutdown.
// Reuse the outer diagnostics signal, with no new deadline, wait or session.
export async function inspectorEvents(
  context: StageContext,
  udid: string,
  signal: AbortSignal,
) {
  const status = await captured('inspector.ndjson', (output) =>
    intoFile(
      context,
      signal,
      'inspector.ndjson',
      [
        'simctl',
        'spawn',
        udid,
        'log',
        'show',
        '--start',
        logStart(context.booted * 1000),
        '--style',
        'ndjson',
        '--info',
        '--debug',
        '--predicate',
        'process == "webinspectord"',
      ],
      output,
    ),
  )
  writeFileSync(join(context.out, 'inspector.status'), status)
}
