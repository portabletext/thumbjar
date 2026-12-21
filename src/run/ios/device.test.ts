import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import type {execute} from '../../process.ts'
import {DeviceError} from '../backend.ts'
import {chooseDevice} from './device.ts'

const BOOTED = 'BBBB2222-0000-0000-0000-000000000003'
const SHUTDOWN = 'AAAA1111-0000-0000-0000-000000000002'

const EMOJI = 'emoji@sw=Emoji'
const ENGLISH = 'en_US@sw=QWERTY;hw=Automatic'
const ENGLISH_JP = 'en_JP@sw=QWERTY;hw=Automatic'
const ROMAJI = 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'
const KANA = 'ja_JP-Kana@sw=Kana-Japanese;hw=Automatic'

const phone = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17'
const tablet = 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M4-8GB'
const mini = 'com.apple.CoreSimulator.SimDeviceType.iPad-mini--5th-generation-'

describe(chooseDevice.name, () => {
  // A shell's own THUMBJAR_IOS_UDID must not reach a test that passes none.
  beforeEach(() => {
    vi.stubEnv('THUMBJAR_IOS_UDID', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  for (const boot of [true, false]) {
    test(`accepts a tablet UDID regardless of simulator name with boot=${boot}`, async () => {
      const host = fixture({[BOOTED]: {identifier: tablet}})
      const device = await chooseDevice(
        host.run,
        {boot, signal: signal(), keyboard: 'en-US', form: 'tablet'},
        {...host.dependencies, udid: BOOTED},
      )
      expect(device.error).toBeUndefined()
    })

    test.each([
      [
        'com.apple.CoreSimulator.SimDeviceType.Apple-Watch',
        'phone',
        'en-US',
        'Unsupported device type com.apple.CoreSimulator.SimDeviceType.Apple-Watch. thumbjar types on iPhone and iPad Pro 11-inch simulators. Set THUMBJAR_IOS_UDID to an iPhone or iPad Pro 11-inch simulator, or unset it to use the thumbjar simulator (`thumbjar setup ios`) or thumbjar-tablet (`thumbjar setup ios --tablet`).',
      ],
      [
        phone,
        'tablet',
        'en-US',
        `Requested form tablet, but ${BOOTED} is a phone (${phone}). Run with --form phone, or set THUMBJAR_IOS_UDID to a tablet simulator (or unset it to use the thumbjar-tablet simulator).`,
      ],
      [
        tablet,
        'phone',
        'en-US',
        `Requested form phone, but ${BOOTED} is a tablet (${tablet}). Run with --form tablet, or set THUMBJAR_IOS_UDID to a phone simulator (or unset it to use the thumbjar simulator).`,
      ],
      [
        mini,
        'tablet',
        'en-US',
        `Unsupported device type ${mini}. thumbjar types on iPhone and iPad Pro 11-inch simulators. Set THUMBJAR_IOS_UDID to an iPhone or iPad Pro 11-inch simulator, or unset it to use the thumbjar simulator (\`thumbjar setup ios\`) or thumbjar-tablet (\`thumbjar setup ios --tablet\`).`,
      ],
      [
        tablet,
        'tablet',
        'ja-JP',
        "The tablet form supports only the en-US keyboard, not ja-JP. Use `--keyboard en-US` (thumbjar run) or `keyboard: 'en-US'` (jarProject), or the phone form.",
      ],
    ] as const)(
      `refuses %s for %s %s with boot=${boot}`,
      async (identifier, form, keyboard, message) => {
        const host = fixture({[BOOTED]: {identifier}})
        const device = await chooseDevice(
          host.run,
          {boot, signal: signal(), keyboard, form},
          {...host.dependencies, udid: BOOTED},
        )
        expect(device.error).toBe(message)
        expect(device.error).not.toContain('simctl delete')
        expect(
          host.calls.filter(
            (call) =>
              !call.includes('list devices') && !call.includes('device.plist'),
          ),
        ).toEqual([])
      },
    )
  }
  test.each([
    [
      'thumbjar',
      'phone',
      tablet,
      `The thumbjar simulator ${BOOTED} is a tablet (${tablet}), not a phone. Run with --form tablet, or delete it with \`xcrun simctl delete ${BOOTED}\` and run \`thumbjar setup ios\` to create a phone.`,
    ],
    [
      'thumbjar-tablet',
      'tablet',
      phone,
      `The thumbjar-tablet simulator ${BOOTED} is a phone (${phone}), not a tablet. Run with --form phone, or delete it with \`xcrun simctl delete ${BOOTED}\` and run \`thumbjar setup ios --tablet\` to create a tablet.`,
    ],
    [
      'thumbjar',
      'phone',
      mini,
      `The thumbjar simulator ${BOOTED} is ${mini}, which thumbjar does not type on. Delete it with \`xcrun simctl delete ${BOOTED}\` and run \`thumbjar setup ios\`.`,
    ],
    [
      'thumbjar-tablet',
      'tablet',
      mini,
      `The thumbjar-tablet simulator ${BOOTED} is ${mini}, which thumbjar does not type on. Delete it with \`xcrun simctl delete ${BOOTED}\` and run \`thumbjar setup ios --tablet\`.`,
    ],
  ] as const)(
    'refuses the %s simulator picked by name for %s when it is %s',
    async (name, form, identifier, message) => {
      const host = fixture({[BOOTED]: {identifier, name}})
      const device = await chooseDevice(
        host.run,
        {boot: true, signal: signal(), keyboard: 'en-US', form},
        host.dependencies,
      )
      expect(device.error).toBe(message)
    },
  )
  test('chooses nothing without `boot`, so a plain `vitest run` keeps the simulator its caller set up', async () => {
    const host = fixture()
    const device = await chooseDevice(
      host.run,
      {boot: false, signal: signal(), keyboard: 'en-US'},
      host.dependencies,
    )
    expect({
      error: device.error,
      boots: device.boots,
      started: await device.start(host.out, signal(), host.log),
      closed: await device.close(),
      calls: host.calls,
    }).toEqual({
      error: undefined,
      boots: false,
      started: {},
      closed: undefined,
      calls: [],
    })
  })

  test('reuses a booted simulator that already holds the keyboards, without shutting it down or writing a plist', async () => {
    const host = fixture({
      [BOOTED]: {
        global: {AppleKeyboards: [ROMAJI, KANA, ENGLISH_JP, EMOJI]},
        sounds: {'keyboard-audio': false},
      },
    })
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'ja-JP'},
      host.dependencies,
    )
    expect({
      notes: device.notes,
      boots: device.boots,
      reused: device.reused,
      started: await device.start(host.out, signal(), host.log),
      closed: await device.close(),
      calls: host.calls,
    }).toEqual({
      notes: [
        `device: the thumbjar simulator ${BOOTED} on iOS 26.2`,
        `device: reusing the booted simulator ${BOOTED}`,
      ],
      boots: false,
      reused: true,
      started: {env: {THUMBJAR_IOS_UDID: BOOTED, THUMBJAR_IOS_VERSION: '26.2'}},
      closed: undefined,
      calls: [
        'xcrun simctl list devices -j',
        'plutil -extract deviceType raw -o - device.plist',
        'plutil -extract AppleKeyboards xml1 -o - .GlobalPreferences.plist',
        'plutil -convert json -o - -',
        'plutil -extract keyboard-audio xml1 -o - com.apple.preferences.sounds.plist',
      ],
    })
  })

  test('reuses a booted simulator whose Kana layout iOS rewrote on an earlier boot', async () => {
    const host = fixture({
      [BOOTED]: {
        global: {
          AppleKeyboards: [
            ROMAJI,
            'ja_JP-Kana@sw=Kana;hw=Automatic',
            ENGLISH_JP,
            EMOJI,
          ],
        },
        sounds: {'keyboard-audio': false},
      },
    })
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'ja-JP'},
      host.dependencies,
    )
    expect({reused: device.reused, boots: device.boots}).toEqual({
      reused: true,
      boots: false,
    })
  })

  test('does not reuse a booted simulator whose keyboard-audio is the string "false", which is not the boolean', async () => {
    const host = fixture({
      [BOOTED]: {
        global: {AppleKeyboards: [ROMAJI, KANA, ENGLISH_JP, EMOJI]},
        sounds: {'keyboard-audio': 'false'},
      },
    })
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'ja-JP'},
      host.dependencies,
    )
    await device.start(host.out, signal(), host.log)
    expect({
      reused: device.reused,
      shutdown: host.calls.filter((call) => call.includes('shutdown')),
      seeded: host.calls.some((call) => call.startsWith('plutil -replace')),
      booted: host.calls.some((call) => call.includes('simctl boot')),
    }).toEqual({
      reused: false,
      shutdown: [`xcrun simctl shutdown ${BOOTED}`],
      seeded: true,
      booted: true,
    })
  })

  test('shuts a booted simulator down to rewrite its keyboards when iOS turned multilingual typing on', async () => {
    const host = fixture({
      [BOOTED]: {
        global: {AppleKeyboards: ['en_US@sw=QWERTY;hw=Automatic;ml=1']},
        sounds: {'keyboard-audio': false},
      },
    })
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      host.dependencies,
    )
    await device.start(host.out, signal(), host.log)
    expect({
      reused: device.reused,
      shutdown: host.calls.filter((call) => call.includes('shutdown')),
      keyboards: host.plist(BOOTED, '.GlobalPreferences.plist').AppleKeyboards,
    }).toEqual({
      reused: false,
      shutdown: [`xcrun simctl shutdown ${BOOTED}`],
      keyboards: [ENGLISH, EMOJI],
    })
  })

  test.each([
    ['is missing emoji', [ENGLISH]],
    [
      'holds an extra keyboard',
      [ENGLISH, EMOJI, 'da_DK@sw=Danish;hw=Automatic'],
    ],
  ] as const)('reseeds a booted simulator that %s', async (_, keyboards) => {
    const host = fixture({
      [BOOTED]: {
        global: {AppleKeyboards: [...keyboards]},
        sounds: {'keyboard-audio': false},
      },
    })
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      host.dependencies,
    )
    await device.start(host.out, signal(), host.log)
    expect({
      reused: device.reused,
      shutdown: host.calls.filter((call) => call.includes('shutdown')),
      keyboards: host.plist(BOOTED, '.GlobalPreferences.plist').AppleKeyboards,
    }).toEqual({
      reused: false,
      shutdown: [`xcrun simctl shutdown ${BOOTED}`],
      keyboards: [ENGLISH, EMOJI],
    })
  })

  test('shuts a booted simulator down to silence it when it holds the keyboards but still clicks', async () => {
    const host = fixture({
      [BOOTED]: {global: {AppleKeyboards: [ENGLISH, EMOJI]}},
    })
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      host.dependencies,
    )
    await device.start(host.out, signal(), host.log)
    expect({
      reused: device.reused,
      boots: device.boots,
      shutdown: host.calls.filter((call) => call.includes('shutdown')),
      sounds: host.plist(BOOTED, 'com.apple.preferences.sounds.plist'),
    }).toEqual({
      reused: false,
      boots: true,
      shutdown: [`xcrun simctl shutdown ${BOOTED}`],
      sounds: {'keyboard-audio': false},
    })
  })

  test("writes the Japanese keyboards, language and locale into a booted simulator's plists while it is shut down, then boots it", async () => {
    const host = fixture({
      [BOOTED]: {global: {AppleKeyboards: [ENGLISH, EMOJI]}},
    })
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'ja-JP'},
      host.dependencies,
    )
    const notes: string[] = []
    const started = await device.start(host.out, signal(), (line) =>
      notes.push(line),
    )
    expect({
      boots: device.boots,
      reused: device.reused,
      started: {env: started.env, booted: typeof started.booted},
      notes: notes.map((line) => line.replace(/in \d+s$/, 'in Ns')),
      // The order matters: the shutdown comes before every write, and the boot after all of them.
      calls: host.calls.filter((call) => !call.startsWith('plutil -extract')),
      global: host.plist(BOOTED, '.GlobalPreferences.plist'),
      preferences: host.plist(BOOTED, 'com.apple.Preferences.plist'),
      sounds: host.plist(BOOTED, 'com.apple.preferences.sounds.plist'),
    }).toEqual({
      boots: true,
      reused: false,
      started: {
        env: {THUMBJAR_IOS_UDID: BOOTED, THUMBJAR_IOS_VERSION: '26.2'},
        booted: 'number',
      },
      notes: [
        `device: shutting the simulator ${BOOTED} down to set up its keyboards and silence its keys`,
        `device: booting the simulator ${BOOTED}`,
        `device: waiting for ${BOOTED} to finish booting`,
        `device: ${BOOTED} booted in Ns`,
      ],
      calls: [
        'xcrun simctl list devices -j',
        'plutil -convert json -o - -',
        `xcrun simctl shutdown ${BOOTED}`,
        // The device already had `AppleKeyboards`, so that key is replaced and every other one inserted.
        'plutil -replace AppleKeyboards -json .GlobalPreferences.plist',
        'plutil -insert AppleKeyboardsExpanded -integer .GlobalPreferences.plist',
        'plutil -insert AppleLanguages -json .GlobalPreferences.plist',
        'plutil -insert AppleLocale -string .GlobalPreferences.plist',
        // The keyboard picker's plist is not there on a device nobody opened Settings on, so it is created first.
        'plutil -create xml1 com.apple.Preferences.plist',
        'plutil -insert KeyboardsCurrentAndNext -json com.apple.Preferences.plist',
        'plutil -insert KeyboardLastUsed -string com.apple.Preferences.plist',
        'plutil -insert KeyboardLastUsedForLanguage -json com.apple.Preferences.plist',
        // The sound setting's own domain, which a simulator nobody silenced does not have either.
        'plutil -create xml1 com.apple.preferences.sounds.plist',
        'plutil -insert keyboard-audio -bool com.apple.preferences.sounds.plist',
        `xcrun simctl boot ${BOOTED}`,
        `xcrun simctl bootstatus ${BOOTED} -b`,
      ],
      global: {
        AppleKeyboards: [ROMAJI, KANA, ENGLISH_JP, EMOJI],
        AppleKeyboardsExpanded: 1,
        AppleLanguages: ['ja', 'en'],
        AppleLocale: 'ja_JP',
      },
      preferences: {
        KeyboardsCurrentAndNext: [ROMAJI, KANA, ENGLISH_JP, EMOJI],
        KeyboardLastUsed: ROMAJI,
        KeyboardLastUsedForLanguage: {
          'ja_JP-Romaji': ROMAJI,
          'ja_JP-Kana': KANA,
          'en_JP': ENGLISH_JP,
          'emoji': EMOJI,
        },
      },
      sounds: {'keyboard-audio': false},
    })
  })

  test('leaves the language and locale alone for English and starts on the text keyboard', async () => {
    const host = fixture({[SHUTDOWN]: {}})
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      {...host.dependencies, udid: SHUTDOWN},
    )
    await device.start(host.out, signal(), host.log)
    expect({
      global: host.plist(SHUTDOWN, '.GlobalPreferences.plist'),
      preferences: host.plist(SHUTDOWN, 'com.apple.Preferences.plist'),
      // Nothing to shut down: this one was not booted.
      shutdown: host.calls.filter((call) => call.includes('shutdown')),
    }).toEqual({
      global: {AppleKeyboards: [ENGLISH, EMOJI], AppleKeyboardsExpanded: 1},
      preferences: {
        KeyboardsCurrentAndNext: [ENGLISH, EMOJI],
        KeyboardLastUsed: ENGLISH,
        KeyboardLastUsedForLanguage: {en_US: ENGLISH, emoji: EMOJI},
      },
      shutdown: [],
    })
  })

  test('shuts down only the simulator it booted, and never one it reused', async () => {
    const host = fixture({
      [SHUTDOWN]: {},
      [BOOTED]: {
        global: {AppleKeyboards: [ENGLISH, EMOJI]},
        sounds: {'keyboard-audio': false},
      },
    })
    const booted = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      {...host.dependencies, udid: SHUTDOWN},
    )
    await booted.start(host.out, signal(), host.log)
    const reused = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      {...host.dependencies, udid: BOOTED},
    )
    await reused.start(host.out, signal(), host.log)
    expect([await booted.close(), await reused.close()]).toEqual([
      {closed: true, line: `device: closed the simulator ${SHUTDOWN}`},
      undefined,
    ])
  })

  test('says the simulator is still running when simctl could not shut it down', async () => {
    const host = fixture({[SHUTDOWN]: {}}, {shutdownStatus: 164})
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      {...host.dependencies, udid: SHUTDOWN},
    )
    await device.start(host.out, signal(), host.log)
    expect(await device.close()).toEqual({
      closed: false,
      line: `DEVICE NOT CLOSED: \`xcrun simctl shutdown ${SHUTDOWN}\` exited with status 164. Shut it down yourself with \`xcrun simctl shutdown ${SHUTDOWN}\`.`,
    })
  })

  test('answers for a simulator simctl lost after its boot, so the run retries it as a lost device', async () => {
    const host = fixture({[SHUTDOWN]: {}})
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      {...host.dependencies, udid: SHUTDOWN},
    )
    await device.start(host.out, signal(), host.log)
    host.lose(SHUTDOWN)
    expect(await device.close()).toEqual({
      closed: true,
      line: `device: the simulator ${SHUTDOWN} was already shut down`,
    })
  })

  test('fails the start when the boot runs out of time, and when bootstatus does', async () => {
    const timedOut = async (stage: 'boot' | 'bootstatus') => {
      const host = fixture({[SHUTDOWN]: {}}, {timeOut: stage})
      const device = await chooseDevice(
        host.run,
        {boot: true, signal: signal(), keyboard: 'en-US'},
        {...host.dependencies, udid: SHUTDOWN, bootSeconds: 900},
      )
      return device.start(host.out, signal(), host.log).then(
        () => undefined,
        (error: unknown) => String(error),
      )
    }
    expect([await timedOut('boot'), await timedOut('bootstatus')]).toEqual([
      `Error: the simulator ${SHUTDOWN} had not booted after 900s`,
      `Error: the simulator ${SHUTDOWN} had not finished booting after 900s: \`simctl bootstatus -b\` never returned`,
    ])
  })

  test('fails the start as a device error when a plist write fails, before it boots anything', async () => {
    const host = fixture({[SHUTDOWN]: {}}, {plutilStatus: 1})
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      {...host.dependencies, udid: SHUTDOWN},
    )
    const error = await device
      .start(host.out, signal(), host.log)
      .catch((error: unknown) => error)
    expect({
      kind: error instanceof DeviceError,
      message: String(error).replace(/ \/\S+\.plist/g, ' <plist>'),
      booted: host.calls.some((call) => call.includes('boot')),
    }).toEqual({
      kind: true,
      message:
        'Error: the simulator\'s keyboard preferences could not be written: `plutil -insert AppleKeyboards -json ["en_US@sw=QWERTY;hw=Automatic","emoji@sw=Emoji"] <plist>` exited with status 1',
      booted: false,
    })
  })

  test('shuts down a simulator its boot left booted when the run was stopped in the middle of that boot', async () => {
    const host = fixture({[SHUTDOWN]: {}}, {hangingBoot: true})
    const stop = new AbortController()
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: stop.signal, keyboard: 'en-US'},
      {...host.dependencies, udid: SHUTDOWN},
    )
    const started = device.start(host.out, stop.signal, host.log).then(
      () => undefined,
      (error: unknown) => String(error),
    )
    await host.booting
    stop.abort(new Error('stopped'))
    await started
    expect({
      closed: await device.close(),
      state: host.state(SHUTDOWN),
    }).toEqual({
      closed: {closed: true, line: `device: closed the simulator ${SHUTDOWN}`},
      state: 'Shutdown',
    })
  })

  test('answers for a boot that failed with the simulator still down, so the run retries it as one that never booted', async () => {
    const host = fixture({[SHUTDOWN]: {}}, {bootStatus: 149})
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      {...host.dependencies, udid: SHUTDOWN},
    )
    const error = await device
      .start(host.out, signal(), host.log)
      .then(() => undefined, String)
    expect({
      error,
      // `closed`, so the run retries the attempt; a device the close never answered for it does not.
      closed: await device.close(),
      state: host.state(SHUTDOWN),
    }).toEqual({
      error: `Error: \`xcrun simctl boot ${SHUTDOWN}\` exited with status 149`,
      closed: {
        closed: true,
        line: `device: the simulator ${SHUTDOWN} never came up`,
      },
      state: 'Shutdown',
    })
  })

  test('answers the reason, before any device work, when there is no simulator to run on', async () => {
    const host = fixture({})
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      host.dependencies,
    )
    expect({
      error: device.error,
      started: await device.start(host.out, signal(), host.log),
      closed: await device.close(),
    }).toEqual({
      error:
        'no simulator named thumbjar and no THUMBJAR_IOS_UDID, so thumbjar has no simulator to run on. Create it with `thumbjar setup ios`, or set THUMBJAR_IOS_UDID to a simulator of your own from `xcrun simctl list devices`.',
      started: {},
      closed: undefined,
    })
  })

  test('answers the reason when simctl itself fails, so the run never touches a device', async () => {
    const host = fixture({}, {listStatus: 72})
    const device = await chooseDevice(
      host.run,
      {boot: true, signal: signal(), keyboard: 'en-US'},
      host.dependencies,
    )
    expect(device.error).toEqual(
      '`xcrun simctl list devices -j` exited with status 72',
    )
  })
})

type Plists = Record<
  string,
  {
    identifier?: string
    /** The name `simctl` lists; the booted simulator is `thumbjar` unless given. */
    name?: string
    global?: Record<string, unknown>
    sounds?: Record<string, unknown>
  }
>

/**
 * A stand-in for `simctl`, `plutil` and the simulator data directory: `plists` names the simulators that exist,
 * each with the keys its `.GlobalPreferences.plist` and `com.apple.preferences.sounds.plist` already hold, and
 * the one in `devices` is booted.
 */
function fixture(
  plists: Plists = {},
  faults: {
    listStatus?: number
    shutdownStatus?: number
    bootStatus?: number
    plutilStatus?: number
    timeOut?: 'boot' | 'bootstatus'
    /** The boot never returns: it leaves the simulator booted and rejects when the caller's signal aborts. */
    hangingBoot?: boolean
  } = {},
) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-sim-')))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  const devices = join(directory, 'Devices')
  const out = join(directory, 'out')
  mkdirSync(out)
  for (const [udid, device] of Object.entries(plists)) {
    const prefs = join(devices, udid, 'data/Library/Preferences')
    mkdirSync(prefs, {recursive: true})
    writeFileSync(
      join(devices, udid, 'device.plist'),
      JSON.stringify({deviceType: device.identifier ?? phone}),
    )
    writeFileSync(
      join(prefs, '.GlobalPreferences.plist'),
      JSON.stringify(device.global ?? {}),
    )
    if (device.sounds !== undefined) {
      writeFileSync(
        join(prefs, 'com.apple.preferences.sounds.plist'),
        JSON.stringify(device.sounds),
      )
    }
  }
  // simctl's own view of each simulator, which the boot and the shutdown below move, so a close that reads it
  // back sees what the calls before it did.
  const states = new Map(
    Object.keys(plists).map((udid) => [
      udid,
      udid === BOOTED ? 'Booted' : 'Shutdown',
    ]),
  )
  const listed = () => ({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [...states].map(
        ([udid, state]) => ({
          name:
            plists[udid]?.name ??
            (udid === BOOTED ? 'thumbjar' : 'iPhone 17 Pro'),
          udid,
          state,
        }),
      ),
    },
  })
  const booting = Promise.withResolvers<void>()
  const calls: string[] = []
  const read = (file: string): Record<string, unknown> => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return {}
    }
  }
  const run: typeof execute = (command, args, options) => {
    options.signal?.throwIfAborted()
    // The call as a reader of the log sees it, with the simulator data path cut to the plist's own name.
    const shown = [command.split('/').at(-1), ...args]
      .map((part) => (part ?? '').split('/').at(-1)!)
      .join(' ')
    if (command.endsWith('plutil')) {
      const [action, key] = args
      const file = args.at(-1)!
      // The value a write carries is in the plist the test reads back; the log says which key went where.
      calls.push(
        action === '-insert' || action === '-replace'
          ? `plutil ${action} ${key} ${args[2]} ${file.split('/').at(-1)}`
          : shown,
      )
      if (action === '-create') {
        writeFileSync(file, '{}')
        return Promise.resolve({status: 0, stdout: '', stderr: ''})
      }
      if (action === '-extract') {
        const plist = read(file)
        if (!(key! in plist)) {
          return Promise.resolve({
            status: 1,
            stdout: '',
            stderr: 'no value at that key path',
          })
        }
        // `raw` prints a string, number or boolean as it is, with a newline, as measured on macOS 15.8.3.
        if (args[2] === 'raw') {
          return Promise.resolve({
            status: 0,
            stdout: `${String(plist[key!])}\n`,
            stderr: '',
          })
        }
        // `keyboard-audio` is the one scalar read as xml1: plutil wraps it in a plist document, as measured.
        if (key === 'keyboard-audio') {
          const value = plist[key]
          const body =
            typeof value === 'boolean'
              ? value
                ? '<true/>'
                : '<false/>'
              : `<string>${String(value)}</string>`
          return Promise.resolve({
            status: 0,
            stdout: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${body}\n</plist>\n`,
            stderr: '',
          })
        }
        return Promise.resolve({
          status: 0,
          stdout: JSON.stringify(plist[key!]),
          stderr: '',
        })
      }
      if (action === '-convert') {
        const text =
          options.stdin !== undefined && typeof options.stdin === 'object'
            ? options.stdin.text
            : ''
        // JSON needs an array or a dictionary at the root: plutil refuses a scalar subtree, as measured.
        return Promise.resolve(
          typeof JSON.parse(text) === 'object' && JSON.parse(text) !== null
            ? {status: 0, stdout: text, stderr: ''}
            : {
                status: 1,
                stdout:
                  '<stdin>: invalid object in plist for destination format\n',
                stderr: '',
              },
        )
      }
      if (faults.plutilStatus !== undefined) {
        return Promise.resolve({
          status: faults.plutilStatus,
          stdout: '',
          stderr: '',
        })
      }
      const plist = read(file)
      const [, , type, raw] = args
      plist[key!] =
        type === '-json'
          ? JSON.parse(raw!)
          : type === '-integer'
            ? Number(raw)
            : type === '-bool'
              ? raw === 'true'
              : raw
      writeFileSync(file, JSON.stringify(plist))
      return Promise.resolve({status: 0, stdout: '', stderr: ''})
    }
    calls.push(shown)
    if (args[1] === 'list') {
      return Promise.resolve(
        faults.listStatus === undefined
          ? {status: 0, stdout: JSON.stringify(listed()), stderr: ''}
          : {status: faults.listStatus, stdout: '', stderr: ''},
      )
    }
    if (args[1] === 'shutdown') {
      if (faults.shutdownStatus !== undefined) {
        return Promise.resolve({
          status: faults.shutdownStatus,
          stdout: '',
          stderr: '',
        })
      }
      // simctl refuses to shut down a simulator that is not booted: "Unable to shutdown device in current state".
      if (states.get(args[2]!) !== 'Booted') {
        return Promise.resolve({status: 149, stdout: '', stderr: ''})
      }
      states.set(args[2]!, 'Shutdown')
      return Promise.resolve({status: 0, stdout: '', stderr: ''})
    }
    if (
      (args[1] === 'boot' && faults.timeOut === 'boot') ||
      (args[1] === 'bootstatus' && faults.timeOut === 'bootstatus')
    ) {
      return Promise.resolve({
        status: 124,
        stdout: '',
        stderr: '',
        timedOut: true as const,
      })
    }
    if (args[1] === 'boot') {
      if (faults.bootStatus !== undefined) {
        return Promise.resolve({
          status: faults.bootStatus,
          stdout: '',
          stderr: '',
        })
      }
      // simctl boots the device before it answers, so a boot the caller never saw return may have booted it too.
      states.set(args[2]!, 'Booted')
      if (faults.hangingBoot === true) {
        booting.resolve()
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            'abort',
            () => reject(options.signal!.reason),
            {once: true},
          )
        })
      }
    }
    return Promise.resolve({status: 0, stdout: '', stderr: ''})
  }
  return {
    out,
    calls,
    run,
    log: () => {},
    /** Waits until the hanging boot has started, so the test stops the run while simctl is in it. */
    booting: booting.promise,
    /** What simctl says `udid`'s state is, after everything the calls before did to it. */
    state: (udid: string) => states.get(udid),
    /** simctl loses `udid` as it does a simulator that crashed after its boot: it lists it shut down. */
    lose: (udid: string) => states.set(udid, 'Shutdown'),
    plist: (udid: string, name: string) =>
      read(join(devices, udid, 'data/Library/Preferences', name)),
    dependencies: {devices},
  }
}

function signal() {
  return AbortSignal.timeout(20_000)
}
