// What `thumbjar run` does on Android at the points the platforms differ: the emulator, `thumbjar prepare`, the
// logcat recorder, the device check and the diagnostics after the tests. The stages around them are in run.ts.

import {spawn} from 'node:child_process'
import {appendFileSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {
  COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
  DIAGNOSTICS_SECONDS,
  PREP_KILL_SECONDS,
  RUN_COMMAND_KILL_SECONDS,
} from '../device/budget.ts'
import {entry} from '../process.ts'
import {RAN_ON_FILE} from '../records.ts'
import {parseRanOn, type RanOn} from '../verdict.ts'
import type {Backend} from './backend.ts'
import {chooseDevice} from './device.ts'
import {retryAfter} from './retry.ts'

/** The status `thumbjar prepare` exits with when Gboard's Japanese dictionary never loaded. */
const DICTIONARY_NOT_LOADED = 3

export const android: Backend = {
  choose: ({boot, signal}) => chooseDevice({boot, signal}),

  prepare: async (context) => {
    // Run-owned, like the records: this run reads only what its own prep wrote. A file an earlier run left that
    // will not go is not read, since nothing says whose it is.
    const cleared = clearRanOn(context.out)
    const phases = join(context.out, 'phases.log')
    const earlier = read(phases).length
    const prepared = await context.execute(
      process.execPath,
      [
        entry('bin'),
        'prepare',
        '--keyboard',
        context.keyboard,
        ...(context.layout === undefined ? [] : ['--layout', context.layout]),
        '--page-url',
        context.pageUrl,
        '--out-dir',
        context.out,
        '--booted',
        String(context.booted),
        ...(context.reused ? ['--reused'] : []),
      ],
      {
        env: context.env,
        killAfter: PREP_KILL_SECONDS,
        signal: context.signal,
        stdout: context.output,
        stderr: context.errors,
      },
    )
    if (prepared.status === 0) {
      const ranOn = cleared ? readRanOn(context.out) : undefined
      return {status: 0, ...(ranOn === undefined ? {} : {ranOn})}
    }
    // The prep logs its own PHASE lines to the same file, so the last reason in them is the one it failed with.
    const failure = read(phases)
      .subarray(earlier)
      .toString()
      .split('\n')
      .map((line) => /PREP FAILED: .*/.exec(line)?.[0])
      .filter((line) => line !== undefined)
      .at(-1)
    return {
      status: prepared.status,
      ...(failure === undefined ? {} : {failure}),
      timing: [
        ...(failure === undefined ? [] : [failure]),
        ...(prepared.status === DICTIONARY_NOT_LOADED
          ? ['PREP DICTIONARY_NOT_LOADED']
          : []),
      ],
    }
  },

  record: (context, seconds) => {
    const capture = spawn(
      process.execPath,
      [
        entry('run/logcat'),
        String(
          seconds +
            RUN_COMMAND_KILL_SECONDS +
            COMMAND_READ_SECONDS +
            COMMAND_KILL_SECONDS +
            DIAGNOSTICS_SECONDS +
            COMMAND_KILL_SECONDS,
        ),
        join(context.out, 'logcat.txt'),
      ],
      {detached: true, stdio: 'ignore', env: context.env},
    )
    capture.unref()
    context.keep(capture)
  },

  check: async (context) => {
    // The check writes the `CHECKED` line to `timing.txt` itself, so a run stopped while it logged keeps the verdict.
    const checked = await context.execute(
      process.execPath,
      [entry('run/check'), join(context.out, 'timing.txt')],
      {
        seconds: COMMAND_READ_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal: context.signal,
        stderr: (chunk) => process.stderr.write(chunk),
      },
    )
    const verdict = checked.stdout.trimEnd()
    return {
      text: `${verdict}${checked.status !== 0 ? `${verdict ? '\n' : ''}unchecked` : ''}`,
      ok: checked.status === 0 && verdict === 'device',
    }
  },

  diagnostics: async (context, signal) => {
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
      const file = join(context.out, name!)
      writeFileSync(file, '')
      const result = await context.execute('adb', args, {
        seconds: DIAGNOSTICS_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal,
        stdout: (chunk) => appendFileSync(file, chunk),
        stderr: (chunk) => process.stderr.write(chunk),
      })
      if (name === 'final.png' && result.status !== 0) {
        await context.log(`diagnostics after the tests rc=${result.status}`)
      }
    }
  },

  retryAfter,
}

/** Removes the `ran-on.json` an earlier run left in `out`, and answers whether none is left to read. */
function clearRanOn(out: string): boolean {
  try {
    rmSync(join(out, RAN_ON_FILE), {force: true})
    return true
  } catch {
    return false
  }
}

/** What `thumbjar prepare` wrote to `ran-on.json`, or `undefined` when it wrote nothing readable. */
function readRanOn(out: string): RanOn | undefined {
  try {
    return parseRanOn(JSON.parse(readFileSync(join(out, RAN_ON_FILE), 'utf8')))
  } catch {
    return undefined
  }
}

function read(file: string): Buffer {
  try {
    return readFileSync(file)
  } catch {
    return Buffer.alloc(0)
  }
}
