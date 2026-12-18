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
import {
  COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
} from '../../device/budget.ts'
import {execute} from '../../process.ts'
import {
  plistStrings,
  readPlistBoolean,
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
  // A scalar subtree is a plist document of its own, as plutil prints it (measured on macOS 15.8.3); an array or a
  // dictionary is carried as JSON here, which the convert below hands back.
  const value = plist[key]
  const scalar = (body) =>
    '<?xml version="1.0" encoding="UTF-8"?>\\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\\n<plist version="1.0">\\n' + body + '\\n</plist>\\n'
  const text =
    typeof value === 'boolean'
      ? scalar(value ? '<true/>' : '<false/>')
      : typeof value === 'number'
        ? scalar('<integer>' + value + '</integer>')
        : typeof value === 'string'
          ? scalar('<string>' + value + '</string>')
          : JSON.stringify({[key]: value})
  if (out === '-') process.stdout.write(text)
  else if (out !== '/dev/null') writeFileSync(out, text)
  process.exit(0)
}
if (args[0] === '-convert') {
  const [, format, , out, file] = args
  const text = file === '-' ? readFileSync(0, 'utf8') : readFileSync(file, 'utf8')
  // JSON needs an array or a dictionary at the root: a scalar root exits 1 with its refusal on stdout, as measured.
  if (format === 'json' && text.startsWith('<?xml')) {
    process.stdout.write('<stdin>: invalid object in plist for destination format\\n')
    process.exit(1)
  }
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

  test('reads a plist with no <data> values, and answers nothing for the integer and string keys beside the keyboards, which plutil cannot convert to JSON', async () => {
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
    ]).toEqual([['en_US@sw=QWERTY;hw=Automatic'], undefined, undefined])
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

describe(readPlistBoolean.name, () => {
  test('reads a boolean key, which the JSON read cannot, and answers nothing for a missing key, a file that is not there or a value that is not a boolean', async () => {
    const {run, directory, plist} = fixture({
      on: true,
      off: false,
      zero: 0,
      count: 2,
      text: 'true',
      stringFalse: 'false',
      AppleKeyboards: ['en_US@sw=QWERTY;hw=Automatic'],
    })
    const read = (file: string, key: string) =>
      readPlistBoolean(run, {
        plist: file,
        key,
        signal: AbortSignal.timeout(20_000),
      })
    expect([
      await read(plist, 'on'),
      await read(plist, 'off'),
      await read(plist, 'stringFalse'),
      await read(plist, 'text'),
      await read(plist, 'zero'),
      await read(plist, 'count'),
      await read(plist, 'absent'),
      await read(plist, 'AppleKeyboards'),
      await read(join(directory, 'absent.plist'), 'on'),
    ]).toEqual([
      true,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })

  test('asks for the key as xml1 under the bounded read options and the caller signal, and takes only a bare <true/> or <false/> body', async () => {
    const seen: unknown[] = []
    const signal = new AbortController().signal
    const plist = (body: string) =>
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n${body}\n</plist>\n`
    const answers = [
      plist('<false/>'),
      plist('  <true/>  '),
      plist('<string>false</string>'),
      plist('<integer>0</integer>'),
      plist('<true/><false/>'),
      '',
    ]
    const run = ((command: string, args: string[], options: unknown) => {
      seen.push([command, args, options])
      return Promise.resolve({
        status: 0,
        stdout: answers.shift()!,
        stderr: '',
      })
    }) as typeof execute
    const read = () =>
      readPlistBoolean(run, {plist: '/p/sounds.plist', key: 'k', signal})
    const read6 = []
    for (let each = 0; each < 6; each += 1) {
      read6.push(await read())
    }
    expect(read6).toEqual([
      false,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(seen[0]).toEqual([
      '/usr/bin/plutil',
      ['-extract', 'k', 'xml1', '-o', '-', '/p/sounds.plist'],
      {
        seconds: COMMAND_READ_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal,
      },
    ])
  })

  test('answers nothing when plutil fails, even if it printed a boolean', async () => {
    const run = (() =>
      Promise.resolve({
        status: 1,
        stdout: '<plist version="1.0">\n<true/>\n</plist>\n',
        stderr: 'boom',
      })) as unknown as typeof execute
    expect(
      await readPlistBoolean(run, {
        plist: '/p',
        key: 'k',
        signal: new AbortController().signal,
      }),
    ).toBeUndefined()
  })

  test('propagates an abort of the signal', async () => {
    const run = ((_c: string, _a: string[], options: {signal: AbortSignal}) => {
      options.signal.throwIfAborted()
      return Promise.resolve({
        status: 0,
        stdout: '<plist version="1.0">\n<true/>\n</plist>\n',
        stderr: '',
      })
    }) as unknown as typeof execute
    const controller = new AbortController()
    controller.abort(new Error('stopped'))
    await expect(
      readPlistBoolean(run, {plist: '/p', key: 'k', signal: controller.signal}),
    ).rejects.toThrow('stopped')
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
