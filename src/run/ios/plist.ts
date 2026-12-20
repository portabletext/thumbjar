// Reading and writing one key of a simulator's preference plists with `plutil`.
//
// A dictionary or array is read in two calls: `plutil -extract <key> xml1 -o -`, then `plutil -convert json -o - -` on
// that subtree. Never `-extract <key> json` on the whole file: once iOS has written a `<data>` value anywhere in it,
// which its daemons do to .GlobalPreferences.plist minutes after boot, that refuses the file with "invalid object in
// plist for destination format", whatever the key's own type is. The extracted subtree holds no `<data>`, so it
// converts. A scalar cannot take that path: `-convert json` refuses a root that is not an array or a dictionary
// (measured on macOS 15.8.3, exit 1, "<stdin>: invalid object in plist for destination format"). A string is read
// with `-extract <key> raw`, in readPlistString. A boolean is read from the xml1 subtree, in readPlistBoolean, because
// `raw` prints the string "false" as it prints the boolean.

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
 * The array or dictionary `key` holds in `file`, parsed from JSON, or `undefined` when the file or the key is not
 * there, or the value is a scalar, which `plutil -convert json` refuses: use `readPlistString` or
 * `readPlistBoolean` for those. Both calls run under `signal`.
 */
export async function readPlistKey(
  run: Run,
  options: {plist: string; key: string; signal: AbortSignal},
): Promise<unknown> {
  const subtree = await run(
    PLUTIL,
    ['-extract', options.key, 'xml1', '-o', '-', options.plist],
    {...bounded, signal: options.signal},
  )
  if (subtree.status !== 0) {
    return undefined
  }
  const json = await run(PLUTIL, ['-convert', 'json', '-o', '-', '-'], {
    ...bounded,
    signal: options.signal,
    stdin: {text: subtree.stdout},
  })
  if (json.status !== 0) {
    return undefined
  }
  try {
    return JSON.parse(json.stdout)
  } catch {
    return undefined
  }
}

/**
 * The string `key` holds in `file`, trimmed, or `undefined` when the file or the key is not there or the value is
 * empty unless `allowEmpty` is set. `-extract <key> raw` prints a string as it is, where `readPlistKey` cannot read one: `plutil -convert json`
 * refuses a plist whose root is not a dictionary or an array.
 */
export async function readPlistString(
  run: Run,
  options: {
    plist: string
    key: string
    signal?: AbortSignal
    allowEmpty?: boolean
    plutil?: string
  },
): Promise<string | undefined> {
  const result = await run(
    options.plutil ?? PLUTIL,
    ['-extract', options.key, 'raw', '-o', '-', options.plist],
    {...bounded, ...(options.signal ? {signal: options.signal} : {})},
  )
  const text = result.stdout.trim()
  return result.status === 0 && (options.allowEmpty || text !== '')
    ? text
    : undefined
}

/** The validated identifier used for selection, the exact model and the key-map cache file name. */
export async function simulatorDeviceType(
  run: Run,
  plist: string,
  options: {signal?: AbortSignal; plutil?: string},
): Promise<{identifier: string} | {reason: string}> {
  const identifier = await readPlistString(run, {
    plist,
    key: 'deviceType',
    allowEmpty: true,
    ...options,
  })
  if (identifier === undefined) {
    return {reason: `Could not read deviceType from ${plist}.`}
  }
  return /^com\.apple\.CoreSimulator\.SimDeviceType\.[\w.()-]+$/.test(
    identifier,
  )
    ? {identifier}
    : {
        reason: `deviceType ${JSON.stringify(identifier)} in device.plist is not a simulator device type identifier.`,
      }
}

/**
 * The boolean `key` holds in `file`, or `undefined` when the file or the key is not there or the value is not a
 * boolean. Read from the xml1 subtree, `plutil -extract <key> xml1 -o -`, whose body is `<true/>` or `<false/>` for a
 * boolean and another element for anything else: `raw` prints the string "false" as it prints the boolean, and
 * `-expect bool` has no measurement behind it. The body must be exactly one of the two, whitespace aside.
 */
export async function readPlistBoolean(
  run: Run,
  options: {plist: string; key: string; signal: AbortSignal},
): Promise<boolean | undefined> {
  const result = await run(
    PLUTIL,
    ['-extract', options.key, 'xml1', '-o', '-', options.plist],
    {...bounded, signal: options.signal},
  )
  if (result.status !== 0) {
    return undefined
  }
  const body = /<plist[^>]*>\s*(<true\/>|<false\/>)\s*<\/plist>/.exec(
    result.stdout,
  )?.[1]
  return body === undefined ? undefined : body === '<true/>'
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
