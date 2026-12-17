import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, onTestFinished, test} from 'vitest'
import {execute} from '../../process.ts'
import {
  plistStrings,
  readPlistKey,
  readPlistString,
  writePlistKey,
} from './plist.ts'

// The real `plutil` is macOS only, so these run against a stand-in on PATH that behaves as it does: a JSON store of
// the plist, with the one refusal this module exists for. Its wording and exit status are what macOS 15's plutil
// gave in run 48099898658 on branch probe/ios-ci-ja.
const PLUTIL = `#!${process.execPath}
const {readFileSync, writeFileSync, existsSync} = require('node:fs')
const args = process.argv.slice(2)
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
// plutil refuses the whole file as JSON once it holds any <data> value, whatever the extracted key's own type is.
const data = (value) =>
  typeof value === 'object' && value !== null
    ? Object.values(value).some(data)
    : typeof value === 'string' && value.startsWith('<data>')
const fail = (message) => {
  process.stderr.write(message + '\\n')
  process.exit(1)
}
if (args[0] === '-create') {
  if (!existsSync(args[2])) writeFileSync(args[2], '{}')
  process.exit(0)
}
if (args[0] === '-extract') {
  const [, key, format, , out, file] = args
  if (!existsSync(file)) fail(file + ': No such file or directory')
  const plist = read(file)
  if (!(key in plist)) fail(file + ': Could not extract value, error: No value at that key path or invalid key path: ' + key)
  if (format === 'json' && data(plist)) {
    fail(file + ': invalid object in plist for destination format')
  }
  // raw prints a string as it is, with a newline, and refuses a value that is not a string, an integer or a boolean.
  if (format === 'raw') {
    if (typeof plist[key] === 'object') fail(file + ': Could not extract value, error: Value at that key path cannot be printed raw')
    process.stdout.write(String(plist[key]) + '\\n')
    process.exit(0)
  }
  const text = JSON.stringify({[key]: plist[key]})
  if (out === '-') process.stdout.write(text)
  else if (out !== '/dev/null') writeFileSync(out, text)
  process.exit(0)
}
if (args[0] === '-convert') {
  const [, format, , out, file] = args
  const text = file === '-' ? readFileSync(0, 'utf8') : readFileSync(file, 'utf8')
  const parsed = JSON.parse(text)
  const [value] = Object.values(parsed)
  if (format === 'json' && data(value)) {
    fail('invalid object in plist for destination format')
  }
  const result = JSON.stringify(value)
  if (out === '-') process.stdout.write(result)
  else writeFileSync(out, result)
  process.exit(0)
}
if (args[0] === '-insert' || args[0] === '-replace') {
  const file = args.at(-1)
  const key = args[1]
  const plist = read(file)
  if (args[0] === '-insert' && key in plist) fail(file + ': Value already exists at that key path')
  if (args[0] === '-replace' && !(key in plist)) fail(file + ': No value at that key path')
  const type = args[2]
  const raw = args[3]
  plist[key] =
    type === '-json' ? JSON.parse(raw) : type === '-integer' ? Number(raw) : raw
  writeFileSync(file, JSON.stringify(plist))
  process.exit(0)
}
fail('unexpected plutil call: ' + args.join(' '))
`

/** `.GlobalPreferences.plist` as a ja simulator wrote it, with the two `<data>` values iOS adds after boot. */
const AFTER_BOOT = {
  'AppleKeyboards': [
    'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic',
    'ja_JP-Kana@sw=Kana;hw=Automatic',
    'en_US@sw=QWERTY;hw=Automatic',
  ],
  'AppleKeyboardsExpanded': 1,
  'AppleLanguages': ['ja', 'en'],
  'com.apple.gms.availability.unifiedReasons': '<data>AQAAAA==</data>',
  'com.apple.gms.availability.useCaseReadiness': '<data>AgAAAA==</data>',
}

describe(readPlistKey.name, () => {
  test('reads the keyboards of a plist iOS has written <data> values into, which it refuses to convert as a whole', async () => {
    const {run, plist, plutil} = fixture(AFTER_BOOT)
    // The read this module replaced, for the file that broke it: plutil refuses it, so the keyboards look missing.
    const wholeFile = await execute(
      plutil,
      ['-extract', 'AppleKeyboards', 'json', '-o', '-', plist],
      {seconds: 10, killAfter: 5},
    )
    expect({
      wholeFile: wholeFile.status,
      refusal: wholeFile.stderr
        .trim()
        .endsWith('invalid object in plist for destination format'),
      read: plistStrings(
        await readPlistKey(run, {
          plist,
          key: 'AppleKeyboards',
          signal: AbortSignal.timeout(20_000),
        }),
      ),
    }).toEqual({
      wholeFile: 1,
      refusal: true,
      read: AFTER_BOOT.AppleKeyboards,
    })
  })

  test('reads a plist with no <data> values, and the integer and string keys beside the keyboards', async () => {
    const {run, plist} = fixture({
      AppleKeyboards: ['en_US@sw=QWERTY;hw=Automatic'],
      AppleKeyboardsExpanded: 1,
      AppleLocale: 'ja_JP',
    })
    const read = (key: string) =>
      readPlistKey(run, {
        plist,
        key,
        signal: AbortSignal.timeout(20_000),
      })
    expect([
      await read('AppleKeyboards'),
      await read('AppleKeyboardsExpanded'),
      await read('AppleLocale'),
    ]).toEqual([['en_US@sw=QWERTY;hw=Automatic'], 1, 'ja_JP'])
  })

  test('answers nothing for a file that is not there and for a key it does not hold', async () => {
    const {run, directory, plist} = fixture({AppleKeyboardsExpanded: 1})
    expect([
      await readPlistKey(run, {
        plist: join(directory, 'absent.plist'),
        key: 'AppleKeyboards',
        signal: AbortSignal.timeout(20_000),
      }),
      await readPlistKey(run, {
        plist,
        key: 'AppleKeyboards',
        signal: AbortSignal.timeout(20_000),
      }),
    ]).toEqual([undefined, undefined])
  })
})

describe(readPlistString.name, () => {
  test('reads a string key, which the JSON read cannot, and answers nothing for a missing, empty or non-string key', async () => {
    const {run, directory, plist} = fixture({
      deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      empty: '  ',
      AppleKeyboards: ['en_US@sw=QWERTY;hw=Automatic'],
    })
    const read = (file: string, key: string) =>
      readPlistString(run, {
        plist: file,
        key,
        signal: AbortSignal.timeout(20_000),
      })
    expect([
      await read(plist, 'deviceType'),
      await read(plist, 'empty'),
      await read(plist, 'absent'),
      await read(plist, 'AppleKeyboards'),
      await read(join(directory, 'absent.plist'), 'deviceType'),
    ]).toEqual([
      'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })
})

describe(writePlistKey.name, () => {
  test('inserts a key the plist does not hold, replaces one it does, and creates a plist that is not there', async () => {
    const {run, directory, plist} = fixture({
      AppleKeyboards: ['en_US@sw=QWERTY;hw=Automatic'],
    })
    const fresh = join(directory, 'com.apple.Preferences.plist')
    const write = (plist: string, key: string, value: string[]) =>
      writePlistKey(run, {
        plist,
        key,
        value,
        signal: AbortSignal.timeout(20_000),
      })
    expect([
      await write(plist, 'AppleKeyboards', [
        '-json',
        '["ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic"]',
      ]),
      await write(plist, 'AppleKeyboardsExpanded', ['-integer', '1']),
      await write(fresh, 'KeyboardLastUsed', [
        '-string',
        'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic',
      ]),
    ]).toEqual([undefined, undefined, undefined])
    expect([
      JSON.parse(readFileSync(plist, 'utf8')),
      JSON.parse(readFileSync(fresh, 'utf8')),
    ]).toEqual([
      {
        AppleKeyboards: ['ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'],
        AppleKeyboardsExpanded: 1,
      },
      {KeyboardLastUsed: 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'},
    ])
  })

  test('answers the plutil call that failed, with what it printed', async () => {
    const {run, directory} = fixture({})
    const failure = await writePlistKey(run, {
      // A directory, which plutil cannot create a plist at.
      plist: directory,
      key: 'AppleKeyboards',
      value: ['-json', '[]'],
      signal: AbortSignal.timeout(20_000),
    })
    expect(
      failure?.startsWith('`plutil -insert AppleKeyboards -json [] '),
    ).toEqual(true)
  })
})

/** A directory with the stand-in `plutil` and a `.GlobalPreferences.plist` holding `plist`. */
function fixture(plist: Record<string, unknown>) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-plist-')))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  const plutil = join(bin, 'plutil')
  writeFileSync(plutil, PLUTIL)
  chmodSync(plutil, 0o755)
  const file = join(directory, '.GlobalPreferences.plist')
  writeFileSync(file, JSON.stringify(plist))
  // The module calls `/usr/bin/plutil`; on a host without one, the test's stand-in takes its place.
  const run: typeof execute = (command, args, options) =>
    execute(command === '/usr/bin/plutil' ? plutil : command, args, options)
  return {directory, plist: file, plutil, run}
}
