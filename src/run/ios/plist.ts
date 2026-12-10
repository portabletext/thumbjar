// Reading and writing one key of a simulator's preference plists with `plutil`.
//
// A read is two calls: `plutil -extract <key> xml1 -o -`, then `plutil -convert json -o - -` on that subtree. Never
// `-extract <key> json` on the whole file: once iOS has written a `<data>` value anywhere in it, which its daemons do
// to .GlobalPreferences.plist minutes after boot, that refuses the file with "invalid object in plist for destination
// format", whatever the key's own type is. The extracted subtree holds no `<data>`, so it always converts.

import {existsSync} from 'node:fs'
import {
  COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
} from '../../device/budget.ts'
import type {execute} from '../../process.ts'

/** The `plutil` the stages call. */
const PLUTIL = '/usr/bin/plutil'

type Run = typeof execute

const bounded = {
  seconds: COMMAND_READ_SECONDS,
  killAfter: COMMAND_KILL_SECONDS,
}

/**
 * What one `plutil` call of a read did, for a caller that has to say why a read answered nothing. Scratch
 * tracing for the iOS ladder's rung 3, not for merge: 2 of 16 fresh runners failed prep on an unreadable
 * `AppleKeyboards`, and the status alone does not name the cause.
 */
export type PlutilCall = {
  /** The call, as it would be typed, without the arguments' own values. */
  args: string[]
  status: number
  /** Whatever plutil printed, trimmed, which is where its refusals are worded. */
  stderr: string
}

/** A read of one key: its value, and what each `plutil` call it took did. */
export type PlistRead = {
  /** The parsed value, or `undefined` when the file, the key or the conversion did not give one. */
  value: unknown
  /** The extract, and the convert when the extract got far enough for one. */
  calls: PlutilCall[]
}

/**
 * The value of `key` in `file`, parsed from JSON, or `undefined` when the file or the key is not there. Both calls
 * run under `signal`.
 */
export async function readPlistKey(
  run: Run,
  options: {plist: string; key: string; signal: AbortSignal},
): Promise<unknown> {
  return (await readPlistKeyTraced(run, options)).value
}

/**
 * {@link readPlistKey} with each `plutil` call's status and stderr beside the value, so a caller can write
 * down why a read answered nothing rather than only that it did.
 */
export async function readPlistKeyTraced(
  run: Run,
  options: {plist: string; key: string; signal: AbortSignal},
): Promise<PlistRead> {
  const calls: PlutilCall[] = []
  const call = async (args: string[], stdin?: string) => {
    const result = await run(PLUTIL, args, {
      ...bounded,
      signal: options.signal,
      ...(stdin === undefined ? {} : {stdin: {text: stdin}}),
    })
    calls.push({args, status: result.status, stderr: result.stderr.trim()})
    return result
  }
  const subtree = await call([
    '-extract',
    options.key,
    'xml1',
    '-o',
    '-',
    options.plist,
  ])
  if (subtree.status !== 0) {
    return {value: undefined, calls}
  }
  const json = await call(['-convert', 'json', '-o', '-', '-'], subtree.stdout)
  if (json.status !== 0) {
    return {value: undefined, calls}
  }
  try {
    return {value: JSON.parse(json.stdout), calls}
  } catch {
    return {value: undefined, calls}
  }
}

/** Each call of a read in one line, for `sim.txt`: the command, its status and anything it printed. */
export function describePlutilCalls(calls: PlutilCall[]): string[] {
  return calls.map(
    ({args, status, stderr}) =>
      `plutil ${args.join(' ')} exited ${status}${stderr ? `: ${stderr}` : ' and printed nothing'}`,
  )
}

/** The strings of a plist array, for a key such as `AppleKeyboards`, or `undefined` when it holds something else. */
export function plistStrings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((each) => typeof each === 'string')
    ? (value as string[])
    : undefined
}

/**
 * Writes `key` in `file`, creating the file when it does not exist and replacing the key when it is already there,
 * as `plutil -insert` refuses a key that exists and `-replace` one that does not. `value` is the pair of arguments
 * that names the value, `['-json', '["a"]']` or `['-string', 'ja_JP']`.
 *
 * Answers the command that failed, with its stderr, or `undefined` once the key holds the value.
 */
export async function writePlistKey(
  run: Run,
  options: {
    plist: string
    key: string
    value: string[]
    signal: AbortSignal
  },
): Promise<string | undefined> {
  const {plist, key, value, signal} = options
  const failure = async (args: string[]) => {
    const result = await run(PLUTIL, args, {...bounded, signal})
    return result.status === 0
      ? undefined
      : `\`plutil ${args.join(' ')}\` exited with status ${result.status}${
          result.stderr.trim() ? `: ${result.stderr.trim()}` : ''
        }`
  }
  if (!existsSync(plist)) {
    // A domain the simulator has not written yet, such as com.apple.Preferences on a device nobody opened Settings on.
    const created = await failure(['-create', 'xml1', plist])
    if (created !== undefined) {
      return created
    }
  }
  const present = await run(
    PLUTIL,
    ['-extract', key, 'xml1', '-o', '/dev/null', plist],
    {...bounded, signal},
  )
  // `-insert` refuses a key that is already there, and `-replace` one that is not.
  return failure([
    present.status === 0 ? '-replace' : '-insert',
    key,
    ...value,
    plist,
  ])
}
