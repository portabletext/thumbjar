import * as childProcesses from 'node:child_process'
import type {ChildProcess} from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {beforeEach, describe, expect, onTestFinished, test, vi} from 'vitest'
import {composing} from '../../composition.ts'
import {PAGE_LOAD_MS} from '../../ios/budget.ts'
import {typeIosText, type IosTypingSession} from '../../ios/key-map.ts'
import {iosKeyMapDirectory} from '../../ios/keys.ts'
import {simulator, xml, type Page} from '../../ios/simulator.test-support.ts'
import {
  invalidateKeyMap,
  readKeyMap,
  StaleKeyMapError,
  writeKeyMap,
  type KeyMap,
} from '../../key-map.ts'
import type {execute} from '../../process.ts'
import {CALLS_FILE, RECORD_VERSION, type CallRecord} from '../../records.ts'
import type {StageContext} from '../backend.ts'
import {iosBackend} from './backend.ts'
import {
  LIVE_SAFARI_LIST,
  NO_SAFARI_LIST,
  TERMINATED_SAFARI_LIST,
} from './launchctl.test-support.ts'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
}))

const {remote} = vi.hoisted(() => ({remote: vi.fn()}))
const realSpawn = childProcesses.spawn
const fetchLocal = fetch
const eventsFile = 'ios-key-map-events.json'
const keyboardTimeout =
  'element ("//XCUIElementTypeKeyboard") still not existing after 15000ms'
/** How WebdriverIO 9.33+ rejects an expired waitForExist: its default message and code WAIT_UNTIL_TIMEOUT. */
function keyboardTimedOut(): Error {
  return Object.assign(new Error(keyboardTimeout), {code: 'WAIT_UNTIL_TIMEOUT'})
}
/** How WebdriverIO 9.27 to 9.32 reject the same wait: the default message, no code. */
function keyboardTimedOutWithoutCode(): Error {
  return new Error(keyboardTimeout)
}
const keyboardFailure = `PREP FAILED: the simulator's keyboard could not be mapped: ${keyboardTimeout}`
vi.mock('webdriverio', () => ({remote}))

const UDID = 'BBBB2222-0000-0000-0000-000000000003'

/** Seconds, not minutes, so a stage whose wait never ends fails the test rather than holding it. */
const WAITS = {simulatorApp: 1, simulatorAppPoll: 0.05, appium: 1}

/** Appium's log of a `POST /session` it never answered, as a WebDriverAgent that never launched leaves. */
const NO_SESSION = `2026-12-08 23:08:38:358 [HTTP] --> POST /session {"capabilities":{}}
2026-12-08 23:18:41:751 [HTTP] <-- POST /session - - ms - -
`

/** Appium's log of a session it opened, after which the driver faulted before any step. */
const SESSION = `2026-12-08 23:17:53:938 [HTTP] --> POST /session {"capabilities":{}}
2026-12-08 23:19:10:512 [HTTP] <-- POST /session 200 76505 ms - 565
`

const IPHONE_17 = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17'
const IPAD_PRO = 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M4'
const IPAD_WIDE = 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4'
const IPAD_DOTTED =
  'com.apple.CoreSimulator.SimDeviceType.iPad-Pro--12.9-inch---(6th-generation)'

/**
 * `xcrun simctl list runtimes -j`, cut to the fields thumbjar reads, with the version and build a macOS runner's
 * `xcrun simctl list runtimes` printed: `iOS 26.2 (26.2 - 23C54) - com.apple.CoreSimulator.SimRuntime.iOS-26-2`.
 */
const RUNTIMES = {
  runtimes: [
    {
      buildversion: '23C54',
      platform: 'iOS',
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-2',
      version: '26.2',
      isAvailable: true,
      name: 'iOS 26.2',
    },
  ],
}

/** `xcrun simctl list devicetypes -j`, cut to the fields used for the exact model. */
const DEVICE_TYPES = {
  devicetypes: [
    {
      productFamily: 'iPad',
      identifier: IPAD_PRO,
      name: 'iPad Pro 11-inch (M4)',
    },
    {
      productFamily: 'iPhone',
      identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
      name: 'iPhone 17 Pro',
    },
    {productFamily: 'iPhone', identifier: IPHONE_17, name: 'iPhone 17'},
  ],
}

/** Appium 4's answer to `GET /status`. */
const STATUS = {
  value: {
    ready: true,
    message: 'The server is ready to accept new connections',
    build: {version: '4.0.0'},
  },
}

/** The three reads a failed preparation takes of the simulator, which every such failure now leaves behind. */
const DIAGNOSTIC = /simctl io \S+ screenshot|launchctl list|log show /

const DEVELOPER = '/Applications/Xcode_16.4.app/Contents/Developer'
const SIMULATOR_APP = `${DEVELOPER}/Applications/Simulator.app`

/** The simulator runtime the fixture's plutil reports, which keys the cached key map. */
const RUNTIME = 'iOS-26-2'

/** A `ja-JP` fixture, whose simulator holds the keyboards a Japanese run sets up. */
const JAPANESE = {
  keyboard: 'ja-JP',
  keyboards: [
    'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic',
    'ja_JP-Kana@sw=Kana;hw=Automatic',
    'en_JP@hw=Automatic;sw=QWERTY',
    'emoji@sw=Emoji',
  ],
} as const

describe('the iOS prepare stage', () => {
  test('reports the exact tablet model, not its form', async () => {
    const host = fixture({appiumAnswers: true})
    host.setDeviceType(IPAD_PRO)
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: {...host.ranOn, model: 'iPad Pro 11-inch (M4)'},
    })
  })

  test('turns the hardware keyboard off, opens the selected Xcode’s Simulator.app on the device, and leaves the Appium that already answers alone', async () => {
    const host = fixture({appiumAnswers: true})
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })
    expect({calls: host.calls, started: host.started}).toEqual({
      calls: [
        'plutil -extract AppleKeyboards xml1 -o - .GlobalPreferences.plist',
        'plutil -convert json -o - -',
        'defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false',
        `defaults write com.apple.iphonesimulator DevicePreferences ${UDID} -dict-add`,
        `xcrun simctl spawn ${UDID} defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true`,
        `xcrun simctl spawn ${UDID} launchctl list`,
        'xcode-select -p',
        `open -a ${SIMULATOR_APP} --args -CurrentDeviceUDID ${UDID}`,
        `pgrep -f ${SIMULATOR_APP}`,
        // What the prepared simulator runs, read once it is ready: the iOS version is the one device selection chose.
        'xcrun simctl list runtimes -j',
        'xcrun simctl list devicetypes -j',
        'plutil -extract deviceType raw -o - device.plist',
      ],
      started: [],
    })
  })

  test('takes Safari’s one-time tips away before Appium is there to launch Safari', async () => {
    const host = fixture({appiumAnswers: false, appiumInstalled: true})
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })
    // TipKit reads the switch as Safari launches, and Appium's first session launches Safari, so a write made
    // after Appium was up would reach Safari one launch too late and the tip would still take the first tap.
    expect(host.calledBeforeAppium()).toContain(
      `xcrun simctl spawn ${UDID} defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true`,
    )
  })

  test('fails naming the write when Safari’s tips cannot be taken away, rather than typing into a tip', async () => {
    const host = fixture({appiumAnswers: true, tipsStatus: 1})
    const prepared = await iosBackend(WAITS).prepare(host.context)
    const failure =
      'PREP FAILED: `xcrun simctl spawn <udid> defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true` exited with status 1: the domain/default pair does not exist'
    expect({
      prepared,
      rest: host.calls.filter((call) => call.startsWith('xcode-select')),
    }).toEqual({
      prepared: {status: 1, failure, timing: [failure]},
      rest: [],
    })
  })

  test('writes sim.txt with the simulator and the keyboards it came up with', async () => {
    const host = fixture({
      appiumAnswers: true,
      ...JAPANESE,
    })
    await iosBackend(WAITS).prepare(host.context)
    expect(readFileSync(join(host.out, 'sim.txt'), 'utf8')).toEqual(
      [
        `udid ${UDID}`,
        'ios 26.2',
        'keyboard ja-JP',
        'wanted ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic ja_JP-Kana@sw=Kana-Japanese;hw=Automatic en_JP@sw=QWERTY;hw=Automatic emoji@sw=Emoji',
        'AppleKeyboards after boot: ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic ja_JP-Kana@sw=Kana;hw=Automatic en_JP@hw=Automatic;sw=QWERTY emoji@sw=Emoji',
        'settled yes',
        '',
      ].join('\n'),
    )
  })

  test('says the keyboards were unreadable rather than leaving sim.txt out, when plutil could not read them', async () => {
    const host = fixture({appiumAnswers: true, keyboards: null})
    await iosBackend(WAITS).prepare(host.context)
    expect(
      readFileSync(join(host.out, 'sim.txt'), 'utf8').split('\n').slice(-3, -1),
    ).toEqual(['AppleKeyboards after boot: unreadable', 'settled no'])
  })

  test('fails before it prepares anything when iOS turned multilingual typing on after the boot', async () => {
    const host = fixture({
      appiumAnswers: true,
      keyboards: ['en_US@sw=QWERTY;hw=Automatic;ml=1', 'da_DK@ml=1'],
    })
    const prepared = await iosBackend(WAITS).prepare(host.context)
    const failure =
      'PREP FAILED: iOS turned multilingual typing on. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic;ml=1, da_DK@ml=1], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic, emoji@sw=Emoji]. A test typing on those keyboards would not be typing on the ones this run set up.'
    expect({
      prepared,
      // The stages after the check never ran, so nothing was written to or started on a simulator the run
      // fails on. The failure's own diagnostics only read the simulator, and are pinned on their own below.
      rest: host.calls.filter(
        (call) => !call.startsWith('plutil') && !DIAGNOSTIC.test(call),
      ),
      // Still written, so a reader of the artifacts sees the list the run failed on.
      sim: readFileSync(join(host.out, 'sim.txt'), 'utf8')
        .split('\n')
        .slice(-3, -1),
    }).toEqual({
      prepared: {status: 1, failure, timing: [failure]},
      rest: [],
      sim: [
        'AppleKeyboards after boot: en_US@sw=QWERTY;hw=Automatic;ml=1 da_DK@ml=1',
        'settled no',
      ],
    })
  })

  test('fails when iOS no longer holds the Japanese device’s English keyboard', async () => {
    const changed = fixture({
      appiumAnswers: true,
      keyboard: 'ja-JP',
      keyboards: [
        'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic',
        'ja_JP-Kana@sw=Kana;hw=Automatic',
        'en_US@sw=QWERTY;hw=Automatic',
        'emoji@sw=Emoji',
      ],
    })
    expect((await iosBackend(WAITS).prepare(changed.context)).failure).toEqual(
      'PREP FAILED: the simulator no longer holds en_JP@sw=QWERTY;hw=Automatic. AppleKeyboards is [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana;hw=Automatic, en_US@sw=QWERTY;hw=Automatic, emoji@sw=Emoji], and thumbjar set up [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana-Japanese;hw=Automatic, en_JP@sw=QWERTY;hw=Automatic, emoji@sw=Emoji]. A test typing on those keyboards would not be typing on the ones this run set up.',
    )
  })

  test('stops before later stages when emoji is missing after boot', async () => {
    const host = fixture({
      appiumAnswers: true,
      keyboards: ['en_US@sw=QWERTY;hw=Automatic'],
    })
    const prepared = await iosBackend(WAITS).prepare(host.context)
    const failure =
      'PREP FAILED: the simulator no longer holds emoji@sw=Emoji. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic, emoji@sw=Emoji]. A test typing on those keyboards would not be typing on the ones this run set up.'
    expect(prepared).toEqual({status: 1, failure, timing: [failure]})
    expect(readFileSync(join(host.out, 'sim.txt'), 'utf8')).toContain(
      'settled no\n',
    )
    expect(
      host.calls.filter(
        (call) => !call.startsWith('plutil') && !DIAGNOSTIC.test(call),
      ),
    ).toEqual([])
  })

  test('starts the Appium thumbjar setup installed when nothing answers, and hands it to the run to stop', async () => {
    const host = fixture({appiumAnswers: false, appiumInstalled: true})
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })
    expect({
      started: host.started,
      kept: host.kept.length,
      log: host.phases.filter((line) => line.startsWith('device: starting')),
    }).toEqual({
      started: [
        `${host.appium} --keep-alive-timeout 1800 --log ${join(host.out, 'appium.log')} --log-level info`,
      ],
      kept: 1,
      log: [
        `device: starting Appium, its log in ${join(host.out, 'appium.log')}`,
      ],
    })
  })

  test('starts that Appium with the APPIUM_HOME thumbjar setup ios installed the XCUITest driver into', async () => {
    const host = fixture({appiumAnswers: false, appiumInstalled: true})
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })
    expect(host.startedHomes).toEqual([
      join(host.home, '.thumbjar/appium/home'),
    ])
  })

  test('records the XCUITest driver thumbjar setup ios installed when the run started that Appium', async () => {
    const host = fixture({
      appiumAnswers: false,
      appiumInstalled: true,
      driverInstalled: '13.1.3',
    })
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: {...host.ranOn, driver: '13.1.3'},
    })
  })

  test('records no driver for an Appium that already answered, whose driver the run cannot know', async () => {
    const host = fixture({appiumAnswers: true, driverInstalled: '13.1.3'})
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })
  })

  test('ends the preparation as a stop does when the run is stopped while it reads what the simulator runs', async () => {
    const host = fixture({appiumAnswers: true})
    const stop = new AbortController()
    const prepare = iosBackend(WAITS).prepare({
      ...host.context,
      signal: stop.signal,
      execute: (command, args, options) => {
        if (args[1] === 'list' && args[2] === 'runtimes') {
          stop.abort(new Error('the run was stopped'))
          return Promise.reject(options.signal?.reason)
        }
        return host.context.execute(command, args, options)
      },
    })
    await expect(prepare).rejects.toThrow('the run was stopped')
  })

  test('leaves out the Appium version when its `/status` names none, and still prepares', async () => {
    const host = fixture({appiumAnswers: true, status: {value: {ready: true}}})
    const {appium: _, ...rest} = host.ranOn
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: rest,
    })
  })

  test('fails pointing at thumbjar setup when nothing answers and Appium is not installed, without starting anything', async () => {
    const host = fixture({appiumAnswers: false, appiumInstalled: false})
    const prepared = await iosBackend(WAITS).prepare(host.context)
    expect({
      prepared,
      started: host.started,
    }).toEqual({
      prepared: {
        status: 1,
        failure: `PREP FAILED: nothing answers http://127.0.0.1:4723/status and there is no Appium at ${host.appium}, so thumbjar cannot drive Safari on the simulator. Install it with \`thumbjar setup ios\`, or start an Appium server with the XCUITest driver on port 4723 yourself.`,
        timing: [
          `PREP FAILED: nothing answers http://127.0.0.1:4723/status and there is no Appium at ${host.appium}, so thumbjar cannot drive Safari on the simulator. Install it with \`thumbjar setup ios\`, or start an Appium server with the XCUITest driver on port 4723 yourself.`,
        ],
      },
      started: [],
    })
  })

  test('fails naming the binary when Appium cannot be run at all, rather than letting the error kill the run', async () => {
    const host = fixture({
      appiumAnswers: false,
      appiumInstalled: true,
      appiumRuns: false,
    })
    const prepared = await iosBackend(WAITS).prepare(host.context)
    expect(prepared.failure).toEqual(
      `PREP FAILED: the Appium server at ${host.appium} could not be started: Error: spawn ${host.appium} EACCES`,
    )
  })

  test('fails when the Simulator.app does not come up, and never reaches Appium', async () => {
    const host = fixture({appiumAnswers: true, simulatorApp: false})
    const prepared = await iosBackend(WAITS).prepare(host.context)
    expect({
      failure: prepared.failure,
      appium: host.calls.filter((call) => call.includes('appium')),
    }).toEqual({
      failure: `PREP FAILED: ${SIMULATOR_APP} did not start within 1s`,
      appium: [],
    })
  })
})

describe('the iOS key map stage', () => {
  test.each([
    ['17.0', false, 'ready', 'prebuilt'],
    ['26.2', true, 'ready', 'external Appium'],
    ['26.2', false, 'missing', 'no prepared runner'],
    ['26.2', false, 'invalid', 'platform'],
    ['16.4', false, 'ready', 'requires iOS 17'],
  ] as const)(
    'iOS %s, external %s, cache %s: %s',
    async (runtime, external, cache, mode) => {
      const host = fixture({appiumInstalled: true, appiumAnswers: external})
      const root = join(host.home, '.thumbjar/appium')
      const wda = join(
        root,
        'home/node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent',
      )
      mkdirSync(wda, {recursive: true})
      writeFileSync(
        join(wda, 'package.json'),
        JSON.stringify({version: '13.1.0'}),
      )
      const runner = join(
        root,
        'wda/13.1.0-arm64/WebDriverAgentRunner-Runner.app',
      )
      if (cache !== 'missing') {
        const plugin = join(runner, 'PlugIns/WebDriverAgentRunner.xctest')
        mkdirSync(plugin, {recursive: true})
        writeFileSync(join(plugin, 'WebDriverAgentRunner'), 'binary', {
          mode: 0o755,
        })
        writeFileSync(join(runner, 'Runner'), 'binary', {mode: 0o755})
        writeFileSync(
          join(runner, 'Info.plist'),
          JSON.stringify({
            CFBundleIdentifier: 'com.facebook.WebDriverAgentRunner.xctrunner',
            CFBundleExecutable: 'Runner',
          }),
        )
      }
      const run = host.context.execute
      host.context.execute = (command, args, options) => {
        const answer = (stdout: string) =>
          Promise.resolve({status: 0, stdout, stderr: ''})
        if (command.endsWith('sysctl')) {
          return answer('1')
        }
        if (command.endsWith('xcodebuild')) {
          return answer('Xcode 26.2\nBuild version 17C52')
        }
        if (args.at(-1) === join(runner, 'Info.plist')) {
          return answer(
            JSON.parse(readFileSync(join(runner, 'Info.plist'), 'utf8'))[
              args[1]!
            ],
          )
        }
        if (args[0] === 'lipo') {
          return answer('arm64')
        }
        if (args[0] === 'vtool') {
          return answer(
            cache === 'invalid' ? 'platform IOS' : 'platform IOSSIMULATOR',
          )
        }
        return run(command, args, options)
      }
      host.context.env.THUMBJAR_IOS_VERSION = runtime
      host.context.env.THUMBJAR_IOS_WDA_PATH = '/stale.app'
      expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
      const expected = mode === 'prebuilt' ? runner : undefined
      expect(host.context.env.THUMBJAR_IOS_WDA_PATH).toBe(expected)
      const caps = host.remote.mock.calls[0]![0].capabilities
      expect(caps['appium:prebuiltWDAPath']).toBe(expected)
      expect(caps['appium:usePreinstalledWDA']).toBe(
        expected ? true : undefined,
      )
      const logs = host.phases.filter((line) => line.includes('WebDriverAgent'))
      expect(logs).toHaveLength(1)
      expect(logs[0]).toContain(mode)
      if (!external) {
        for (const fact of [
          '13.1.0',
          'arm64',
          `iOS ${runtime}`,
          'Xcode 26.2',
          expected ? 'prebuilt' : 'Xcode build',
        ]) {
          expect(logs[0]).toContain(fact)
        }
      }
    },
  )

  test('maps the simulator keyboard into the out directory, so the tests never walk it', async () => {
    const host = fixture({appiumAnswers: true})

    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })

    const cacheFile = host.cacheFile(RUNTIME, 'en-US', 'english')
    const map = readKeyMap(join(host.out, 'thumbjar-keys.json'))
    expect({
      keyboard: map?.keyboard,
      layout: map?.layout,
      cacheFile: map?.cacheFile,
      pages: map?.pages.map(({name}) => name).sort(),
      sessions: host.remote.mock.calls.length,
      closed: host.safari.deleteSession.mock.calls.length,
      phases: host.phases.filter((line) => line.includes('key map')),
    }).toEqual({
      keyboard: 'en-US',
      layout: 'english',
      cacheFile,
      pages: [
        'english letters',
        'english numbers',
        'english symbols',
        'english uppercase',
      ],
      sessions: 1,
      closed: 1,
      phases: [
        'device: mapping the simulator keyboard for its key map',
        'device: iOS key map page served GET /',
        'device: iOS key map walked 4 pages',
        'device: the iOS key map holds 4 pages',
      ],
    })
    // The cache keeps the same map, less the path to itself.
    const {cacheFile: _written, ...cached} = map!
    expect(cached.runtime).toBe(RUNTIME)
    expect(cached.deviceType).toBe(IPHONE_17)
    expect(readKeyMap(cacheFile)).toEqual(cached)
    // Walked on a scratch page of its own, served from the host, not on the page under test.
    expect(host.safari.url.mock.calls[0]?.[0]).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/$/,
    )
  })

  test('records page events when the expired waits carry no error code', async () => {
    const host = fixture({appiumAnswers: true})
    host.safari.keyboardWait.mockRejectedValue(keyboardTimedOutWithoutCode())

    expect((await iosBackend(WAITS).prepare(host.context)).failure).toBe(
      keyboardFailure,
    )
    const trace = JSON.parse(readFileSync(join(host.out, eventsFile), 'utf8'))
    expect(
      trace.records.map((record: {mark?: string}) => record.mark),
    ).toContain('second wait timed out')
  })

  test('records page events and host marks when both keyboard waits expire', async () => {
    const host = fixture({appiumAnswers: true})
    const {keyboardWait, fallback, click, post} = host.safari
    keyboardWait.mockRejectedValue(keyboardTimedOut())
    const event = {
      type: 'touchstart',
      pageTime: 123,
      target: {id: 'field', tag: 'TEXTAREA'},
    }
    click.mockImplementationOnce(() => post(event))

    expect((await iosBackend(WAITS).prepare(host.context)).failure).toBe(
      keyboardFailure,
    )
    expect(click).toHaveBeenCalledOnce()
    expect(fallback).toHaveBeenCalledOnce()
    expect(host.safari.commands).toEqual(['WEBVIEW_1', 'NATIVE_APP'])
    expect(keyboardWait.mock.calls).toEqual([
      [{timeout: 15000}],
      [{timeout: 15000}],
    ])
    const trace = JSON.parse(readFileSync(join(host.out, eventsFile), 'utf8'))
    const {clockAnchor, ...capture} = trace
    expect(clockAnchor).toBeGreaterThan(0)
    let previous = clockAnchor
    for (const record of trace.records) {
      expect(record.hostTime).toBeGreaterThanOrEqual(previous)
      previous = record.hostTime
      delete record.hostTime
    }
    const mark = (name: string) => ({mark: name})
    expect(capture).toEqual({
      version: 1,
      dropped: 0,
      records: [
        mark('navigation returned'),
        mark('field found'),
        mark('first click start'),
        event,
        mark('first click end'),
        mark('first keyboard wait timed out'),
        mark('fallback click start'),
        mark('fallback click end'),
        mark('second wait timed out'),
      ],
    })
    expect(
      host.phases.filter(
        (line) =>
          line.includes('page served') ||
          line.includes('keyboard never appeared'),
      ),
    ).toEqual([
      'device: iOS key map page served GET /',
      `device: iOS key map: keyboard never appeared; the page reported 1 event (touchstart), see ${eventsFile}`,
    ])
  })

  test.each([false, true])(
    'starts the walk without diagnostic reads or output (fallback: %s)',
    async (retry) => {
      const host = fixture({appiumAnswers: true})
      const {keyboardWait, fallback, click, commands, post} = host.safari
      click.mockImplementationOnce(() => post({type: 'pointerdown'}))
      if (retry) {
        keyboardWait.mockRejectedValueOnce(keyboardTimedOut())
      }
      expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
      expect(commands.slice(0, 3)).toEqual([
        'WEBVIEW_1',
        'NATIVE_APP',
        'mobile: source',
      ])
      expect(click).toHaveBeenCalledOnce()
      expect(fallback).toHaveBeenCalledTimes(retry ? 1 : 0)
      expect(keyboardWait).toHaveBeenCalledTimes(retry ? 2 : 1)
      expectNoEvents(host)
    },
  )

  test.each(['first wait', 'second wait', 'field click', 'fallback click'])(
    'keeps a failure of the %s without reporting a missing keyboard',
    async (stage) => {
      const host = fixture({appiumAnswers: true})
      const {keyboardWait, click, fallback} = host.safari
      const lost = new Error('Invalid Session ID')
      const failed = new Error('tap failed')
      keyboardWait.mockRejectedValueOnce(
        stage === 'first wait' ? lost : keyboardTimedOut(),
      )
      keyboardWait.mockRejectedValueOnce(
        stage === 'first wait' ? keyboardTimedOut() : lost,
      )
      if (stage === 'field click') {
        click.mockRejectedValueOnce(failed)
      } else if (stage === 'fallback click') {
        fallback.mockRejectedValueOnce(failed)
      }
      const reason =
        stage === 'first wait'
          ? keyboardTimeout
          : stage === 'second wait'
            ? lost.message
            : failed.message
      expect((await iosBackend(WAITS).prepare(host.context)).failure).toBe(
        `PREP FAILED: the simulator's keyboard could not be mapped: ${reason}`,
      )
      expectNoEvents(host)
    },
  )

  test('notes no event after the first click when the page posts nothing', async () => {
    const host = fixture({appiumAnswers: true})
    host.safari.keyboardWait.mockRejectedValue(keyboardTimedOut())
    expect((await iosBackend(WAITS).prepare(host.context)).failure).toBe(
      keyboardFailure,
    )
    expect(host.phases).toContain(
      `device: iOS key map: keyboard never appeared; the page reported no event after the first click, see ${eventsFile}`,
    )
    expect(existsSync(join(host.out, eventsFile))).toBe(true)
  })

  test('notes an unwritable events file without replacing the keyboard timeout', async () => {
    const host = fixture({appiumAnswers: true})
    mkdirSync(join(host.out, eventsFile), {recursive: true})
    host.safari.keyboardWait.mockRejectedValue(keyboardTimedOut())
    expect((await iosBackend(WAITS).prepare(host.context)).failure).toBe(
      keyboardFailure,
    )
    expect(
      host.phases.filter((line) =>
        line.includes(`could not write ${eventsFile}`),
      ),
    ).toHaveLength(1)
  })

  test('caps the combined timeline at 500 and counts dropped events', async () => {
    const host = fixture({appiumAnswers: true})
    const {keyboardWait, click, post} = host.safari
    keyboardWait.mockRejectedValue(keyboardTimedOut())
    click.mockImplementationOnce(async () => {
      for (let batch = 0; batch < 25; batch++) {
        await Promise.all(
          Array.from({length: 20}, () => post({type: 'selectionchange'})),
        )
      }
    })
    expect((await iosBackend(WAITS).prepare(host.context)).failure).toBe(
      keyboardFailure,
    )
    const trace = JSON.parse(readFileSync(join(host.out, eventsFile), 'utf8'))
    expect(trace.records).toHaveLength(500)
    expect(trace.records.at(-1).mark).toBe('second wait timed out')
    expect(trace.dropped).toBe(8)
  })

  test('the served key map page reports events without changing focus, selection or composition', async () => {
    const host = fixture({appiumAnswers: true})
    await iosBackend(WAITS).prepare(host.context)
    const beacon = vi.fn((_path: string, _body: string) => true)
    const keepalive = vi.fn(() => Promise.resolve())
    const {window} = new JSDOM(host.safari.html, {
      runScripts: 'dangerously',
      beforeParse(page) {
        Object.assign(page.navigator, {sendBeacon: beacon})
        Object.assign(page, {
          fetch: keepalive,
          visualViewport: Object.assign(new page.EventTarget(), {
            width: 375,
            height: 600,
            offsetTop: 2,
          }),
        })
      },
    })
    onTestFinished(() => window.close())
    await new Promise((resolve) => window.addEventListener('load', resolve))
    const {document} = window
    const field = document.querySelector('textarea')!
    const reports = () =>
      beacon.mock.calls.map(([path, body]) => {
        expect(path).toBe('/events')
        return JSON.parse(body)
      })
    expect(reports().map((record) => record.type)).toEqual(['load'])
    expect(document.activeElement).toBe(document.body)
    field.value = 'abc'
    field.setSelectionRange(1, 2)
    const tap = new window.Event('touchstart', {cancelable: true})
    expect(field.dispatchEvent(tap)).toBe(true)
    expect(reports().at(-1)).toEqual({
      type: 'touchstart',
      pageTime: window.performance.timeOrigin + tap.timeStamp,
      target: {id: 'field', tag: 'TEXTAREA'},
      activeElement: {id: '', tag: 'BODY'},
      hasFocus: false,
      visibilityState: document.visibilityState,
      viewport: {width: 375, height: 600, offsetTop: 2},
    })
    const types = [
      'pointerdown',
      'pointerup',
      'pointercancel',
      'touchend',
      'touchcancel',
      'click',
      'focusin',
      'focusout',
      'selectionchange',
      'visibilitychange',
    ]
    for (const type of types) {
      expect(
        document.body.dispatchEvent(new window.Event(type, {cancelable: true})),
      ).toBe(true)
    }
    for (const type of ['focus', 'blur']) {
      window.dispatchEvent(new window.Event(type))
    }
    for (const type of ['resize', 'scroll']) {
      window.visualViewport!.dispatchEvent(new window.Event(type))
    }
    expect(reports().map((record) => record.type)).toEqual([
      'load',
      'touchstart',
      ...types,
      'focus',
      'blur',
      'resize',
      'scroll',
    ])
    expect(reports()[2].target).toEqual({id: '', tag: 'BODY'})
    expect(document.activeElement).toBe(document.body)
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 2])
    beacon.mockReturnValueOnce(false)
    field.focus()
    expect(keepalive).toHaveBeenCalledWith('/events', {
      method: 'POST',
      body: beacon.mock.calls.at(-2)![1],
      keepalive: true,
    })
    expect(reports().at(-1).activeElement.id).toBe('field')
    field.dispatchEvent(new window.Event('compositionstart'))
    expect(composing(window.__thumbjarComposition)).toBe(true)
    field.dispatchEvent(new window.Event('compositionend'))
    expect(composing(window.__thumbjarComposition)).toBe(false)
    expect(window.__thumbjarComposition).toEqual([
      {type: 'compositionstart'},
      {type: 'compositionend'},
    ])
  })

  test('waits for the key map page instead of tapping into a navigation that returned early', async () => {
    // The XCUITest driver navigates under a 6-second page-load deadline of its own and returns `POST /url`
    // at it whether or not the page loaded, so the field can arrive after the navigation answered.
    const host = fixture({appiumAnswers: true, field: 'after the navigation'})

    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })

    expect({
      pages: readKeyMap(join(host.out, 'thumbjar-keys.json'))?.pages.length,
      // Bounded by thumbjar's own budget rather than by WebdriverIO's default.
      waits: host.safari.waits,
    }).toEqual({pages: 4, waits: [PAGE_LOAD_MS]})
  })

  test('fails saying the key map page never loaded, rather than naming the field it tapped', async () => {
    const host = fixture({appiumAnswers: true, field: 'never fetched'})

    const prepared = await iosBackend(WAITS).prepare(host.context)
    expectNoEvents(host)

    expect(prepared.failure).toEqual(
      `PREP FAILED: the simulator's keyboard could not be mapped: The iOS key map page never loaded: Mobile Safari had no field ${PAGE_LOAD_MS / 1000}s after the navigation to ${host.safari.url.mock.calls[0]![0]} returned.`,
    )
  })

  test('logs each request the key map page server answered, so a failed walk says whether Safari fetched it', async () => {
    const host = fixture({appiumAnswers: true, field: 'fetched, never shown'})

    await iosBackend(WAITS).prepare(host.context)

    // The walk failed with the page served, which says the next occurrence is a Safari that fetched the
    // page and did not show it, not one that never asked for it.
    expect(host.phases.filter((line) => line.includes('page served'))).toEqual([
      'device: iOS key map page served GET /',
    ])
  })

  test('surfaces a wait that failed for a reason of its own, rather than calling it a page that never loaded', async () => {
    const host = fixture({appiumAnswers: true, field: 'session lost'})

    const prepared = await iosBackend(WAITS).prepare(host.context)

    // Only a wait that ran out says the page stayed empty. A session that went away under the wait, and
    // every other failure of it, keeps the reason it came with.
    expect(prepared.failure).toEqual(
      "PREP FAILED: the simulator's keyboard could not be mapped: Invalid Session ID: A session is either terminated or not started",
    )
  })

  test('maps the keyboard the project types on, reached with the globe', async () => {
    const host = fixture({appiumAnswers: true, ...JAPANESE})

    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })

    const map = readKeyMap(join(host.out, 'thumbjar-keys.json'))
    expect({
      keyboard: map?.keyboard,
      layout: map?.layout,
      pages: map?.pages.map(({name}) => name).sort(),
      // The globe went from English to Romaji before the walk, which ends on the letters with the field empty.
      firstTap: host.safari.state.taps[0],
      left: [host.safari.state.page, host.safari.state.text],
    }).toEqual({
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [
        'romaji letters',
        'romaji numbers',
        'romaji symbols',
        'romaji uppercase',
      ],
      firstTap: 'globe',
      left: ['romaji-letters', ''],
    })
  })

  test('fails the preparation, naming the reason, when the keyboard cannot be mapped', async () => {
    const host = fixture({appiumAnswers: true})
    host.remote.mockRejectedValue(new Error('no Safari session'))

    const prepared = await iosBackend(WAITS).prepare(host.context)

    const failure =
      "PREP FAILED: the simulator's keyboard could not be mapped: no Safari session"
    expect({
      prepared,
      written: existsSync(join(host.out, 'thumbjar-keys.json')),
    }).toEqual({
      prepared: {status: 1, failure, timing: [failure]},
      written: false,
    })
  })

  test('refuses a simulator in landscape before reading or writing any key map', async () => {
    const host = fixture({appiumAnswers: true})
    host.safari.getOrientation.mockResolvedValue('LANDSCAPE')

    const prepared = await iosBackend(WAITS).prepare(host.context)

    const failure = `PREP FAILED: the simulator's keyboard could not be mapped: The iOS simulator ${UDID} is in landscape, and thumbjar only types in portrait. Rotate it to portrait (Device › Rotate Left in Simulator, or Rotate Right) and run again.`
    expect({
      prepared,
      written: existsSync(join(host.out, 'thumbjar-keys.json')),
      cached: existsSync(iosKeyMapDirectory())
        ? readdirSync(iosKeyMapDirectory())
        : [],
      commands: host.safari.commands,
      closed: host.safari.deleteSession.mock.calls.length,
    }).toEqual({
      prepared: {status: 1, failure, timing: [failure]},
      written: false,
      cached: [],
      commands: [],
      closed: 1,
    })
  })

  test('writes the cached map without opening a session', async () => {
    const host = fixture({appiumAnswers: true, ...JAPANESE})
    const cacheFile = host.cacheFile(RUNTIME, 'ja-JP', 'romaji')
    const map = {
      runtime: RUNTIME,
      deviceType: IPHONE_17,
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    }
    writeKeyMap(cacheFile, map)

    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })

    expectNoEvents(host)
    expect({
      written: readKeyMap(join(host.out, 'thumbjar-keys.json')),
      sessions: host.remote.mock.calls.length,
      phases: host.phases.filter((line) => line.includes('key map')),
    }).toEqual({
      written: {...map, cacheFile},
      sessions: 0,
      phases: [
        'device: mapping the simulator keyboard for its key map',
        'device: iOS key map loaded from cache',
        'device: the iOS key map holds 1 pages',
      ],
    })
  })

  test.each([IPHONE_17, IPAD_WIDE, IPAD_DOTTED])(
    'walks the iPad keyboard instead of loading a map for %s on the same runtime',
    async (deviceType) => {
      const host = fixture({appiumAnswers: true})
      host.setDeviceType(deviceType)
      expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
      const file = join(host.out, 'thumbjar-keys.json')
      const first = readKeyMap(file)!

      host.setDeviceType(IPAD_PRO)
      host.onPages(['english-letters'])
      host.remote.mockClear()
      expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
      expect(host.remote).toHaveBeenCalledTimes(1)
      const second = readKeyMap(file)!
      expect(second.cacheFile).not.toBe(first.cacheFile)
      expect(second.deviceType).toBe(IPAD_PRO)

      host.remote.mockClear()
      expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
      expect(host.remote).not.toHaveBeenCalled()
      expect(readKeyMap(file)!.cacheFile).toBe(second.cacheFile)
      invalidateKeyMap(second.cacheFile, iosKeyMapDirectory())
      expect(existsSync(second.cacheFile!)).toBe(false)
      expect(existsSync(first.cacheFile!)).toBe(true)
    },
  )

  test.each([
    {deviceType: IPAD_PRO},
    {runtime: 'iOS-17-5'},
    {keyboard: 'ja-JP'},
    {layout: 'romaji'},
  ])('walks again when the cache content differs by %j', async (mismatch) => {
    const host = fixture({appiumAnswers: true})
    const file = host.cacheFile(RUNTIME, 'en-US', 'english')
    const identity = {
      runtime: RUNTIME,
      deviceType: IPHONE_17,
      keyboard: 'en-US',
      layout: 'english',
    }
    writeKeyMap(file, {
      ...identity,
      ...mismatch,
      pages: [{id: 'letters', name: 'letters', keys: []}],
    })
    expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
    expect(host.remote).toHaveBeenCalledTimes(1)
    const {runtime, deviceType, keyboard, layout} = readKeyMap(file)!
    expect({runtime, deviceType, keyboard, layout}).toEqual(identity)
  })

  test.each([
    {
      deviceType: null,
      why: /^Could not read deviceType from .*device\.plist\.$/,
    },
    {deviceType: '', why: /^deviceType "" in device\.plist is not/},
    {deviceType: '../x', why: /^deviceType "\.\.\/x" in device\.plist is not/},
    {deviceType: 'iPad Pro 11-inch', why: /^deviceType "iPad Pro 11-inch"/},
    {
      deviceType: 'com.apple.CoreSimulator.SimDeviceType.a/b',
      why: /SimDeviceType\.a\/b" in device\.plist is not/,
    },
  ])(
    'walks without a cache when deviceType is unavailable ($deviceType)',
    async ({deviceType, why}) => {
      const host = fixture({appiumAnswers: true})
      host.setDeviceType(deviceType)
      const old = join(
        host.home,
        '.thumbjar',
        `${RUNTIME}.thumbjar-keys-v2-en-US-english.json`,
      )
      writeKeyMap(old, {
        keyboard: 'en-US',
        layout: 'english',
        pages: [{id: 'letters', name: 'letters', keys: []}],
      })
      expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
      expect(host.remote).toHaveBeenCalledTimes(1)
      const map = readKeyMap(join(host.out, 'thumbjar-keys.json'))
      expect(map?.pages).toHaveLength(4)
      expect(map?.cacheFile).toBeUndefined()
      expect(readKeyMap(old)?.pages).toHaveLength(1)
      expect(
        readdirSync(iosKeyMapDirectory()).filter((name) =>
          name.includes('thumbjar-keys'),
        ),
      ).toHaveLength(1)
      const skipped = host.phases
        .filter((phase) =>
          phase.startsWith('device: iOS key map cache not used: '),
        )
        .map((phase) =>
          phase.slice('device: iOS key map cache not used: '.length),
        )
      expect(skipped).toHaveLength(1)
      expect(skipped[0]).toMatch(why)
    },
  )

  test('walks again when the cached map is for another simulator runtime', async () => {
    const host = fixture({
      appiumAnswers: true,
      ...JAPANESE,
      pages: ['romaji-letters'],
    })
    writeKeyMap(host.cacheFile('iOS-17-5', 'ja-JP', 'romaji'), {
      runtime: 'iOS-17-5',
      deviceType: IPHONE_17,
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    })

    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })

    const written = readKeyMap(join(host.out, 'thumbjar-keys.json'))
    expect({
      cacheFile: written?.cacheFile,
      pages: written?.pages.length,
      sessions: host.remote.mock.calls.length,
    }).toEqual({
      cacheFile: host.cacheFile(RUNTIME, 'ja-JP', 'romaji'),
      pages: 4,
      sessions: 1,
    })
  })

  test.each(['v3', 'v4'])(
    'walks again over a %s map with matching device and keyboard',
    async (version) => {
      const host = fixture({appiumAnswers: true})
      const old = join(
        host.home,
        '.thumbjar',
        `${RUNTIME}.thumbjar-keys-${version}-${IPHONE_17}-en-US-english.json`,
      )
      writeKeyMap(old, {
        runtime: RUNTIME,
        deviceType: IPHONE_17,
        keyboard: 'en-US',
        layout: 'english',
        pages: [{id: 'letters', name: 'english letters', keys: []}],
      })

      expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
      expect(host.remote).toHaveBeenCalledTimes(1)
      expect(
        readKeyMap(host.cacheFile(RUNTIME, 'en-US', 'english'))?.pages,
      ).toHaveLength(4)
    },
  )

  test('walks again over a map cached before the space key left the page identity', async () => {
    // A map cached before then holds iOS's space key on every page, so its pages never match the keyboard on screen.
    const host = fixture({
      appiumAnswers: true,
      ...JAPANESE,
      pages: ['romaji-letters'],
    })
    const old = join(
      host.home,
      '.thumbjar',
      `${RUNTIME}.thumbjar-keys-v1-ja-JP-romaji.json`,
    )
    writeKeyMap(old, {
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    })

    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })

    const written = readKeyMap(join(host.out, 'thumbjar-keys.json'))
    expect({
      cacheFile: written?.cacheFile,
      pages: written?.pages.length,
      sessions: host.remote.mock.calls.length,
    }).toEqual({
      cacheFile: host.cacheFile(RUNTIME, 'ja-JP', 'romaji'),
      pages: 4,
      sessions: 1,
    })
  })

  test('counts the enabled keyboards when the preferences also hold data values', async () => {
    // Real plutil refuses `-extract <key> json` on the whole file once it holds any <data> value, which iOS writes
    // into the global preferences after boot. The key's own XML still extracts, and converts on its own.
    const host = fixture({appiumAnswers: true, ...JAPANESE})
    host.fakePlutil(
      [
        `if [ "$1" = -convert ]; then cat > /dev/null; echo '${JSON.stringify(JAPANESE.keyboards)}'; exit 0; fi`,
        'case "$2:$3" in',
        `  runtime:raw) echo com.apple.CoreSimulator.SimRuntime.${RUNTIME} ;;`,
        `  deviceType:raw) echo ${IPHONE_17} ;;`,
        '  AppleKeyboards:json) echo "invalid object in plist for destination format" >&2; exit 1 ;;',
        `  AppleKeyboards:xml1) echo "<plist><array><string>${JAPANESE.keyboards.join('</string><string>')}</string></array></plist>" ;;`,
        '  *) exit 1 ;;',
        'esac',
      ].join('\n'),
    )

    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })

    expect(readKeyMap(join(host.out, 'thumbjar-keys.json'))?.layout).toBe(
      'romaji',
    )
  })

  test("names the simulator's preferences file when it cannot count the enabled keyboards", async () => {
    const host = fixture({appiumAnswers: true})
    host.fakePlutil(
      [
        'case "$2" in',
        `  runtime) echo com.apple.CoreSimulator.SimRuntime.${RUNTIME} ;;`,
        '  *) echo "file does not exist" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    )

    const prepared = await iosBackend(WAITS).prepare(host.context)

    expect({
      failure: prepared.failure,
      sessions: host.remote.mock.calls.length,
    }).toEqual({
      failure: `PREP FAILED: the simulator's keyboard could not be mapped: Could not read AppleKeyboards from ${host.preferences}: file does not exist.`,
      sessions: 0,
    })
  })

  test('fails the preparation when the optional webdriverio peer the walk needs is not installed', async () => {
    const host = fixture({appiumAnswers: true})
    // The key map module imports `webdriverio` itself, so a consumer without the optional peer meets the
    // module's own load failure where the stage reaches for it.
    vi.doMock('../../ios/keys.ts', () => {
      throw new Error("Cannot find package 'webdriverio'")
    })
    vi.resetModules()
    onTestFinished(() => {
      vi.doUnmock('../../ios/keys.ts')
      vi.resetModules()
    })
    const {iosBackend: withoutPeer} = await import('./backend.ts')

    const prepared = await withoutPeer(WAITS).prepare(host.context)

    // The load error itself is the module loader's, so only the reason thumbjar puts in front of it is pinned.
    const named =
      "PREP FAILED: the simulator's keyboard could not be mapped: thumbjar needs the optional `webdriverio` peer dependency to drive Safari, see the thumbjar README: "
    expect({
      status: prepared.status,
      named: prepared.failure?.startsWith(named),
      timing: prepared.timing,
    }).toEqual({status: 1, named: true, timing: [prepared.failure]})
  })

  test('says where the map came from even when it cannot be written to the out directory', async () => {
    const host = fixture({appiumAnswers: true, ...JAPANESE})
    writeKeyMap(host.cacheFile(RUNTIME, 'ja-JP', 'romaji'), {
      runtime: RUNTIME,
      deviceType: IPHONE_17,
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    })
    // A directory where the map file goes, so writing it fails after the stage read the cache.
    mkdirSync(join(host.out, 'thumbjar-keys.json'))

    const prepared = await iosBackend(WAITS).prepare(host.context)

    expect({
      status: prepared.status,
      phases: host.phases.filter((line) => line.includes('key map')),
    }).toEqual({
      status: 1,
      phases: [
        'device: mapping the simulator keyboard for its key map',
        'device: iOS key map loaded from cache',
      ],
    })
  })

  test('walks the keyboard again after a step found the keyboard on screen is not a page of the map', async () => {
    const host = fixture({appiumAnswers: true, ...JAPANESE})

    expect(
      await walksAgainAfter(
        host,
        liveKeyboard('changed', {
          changed: xml['romaji-letters'].replaceAll('"q"', '"ä"'),
        }),
      ),
    ).toEqual({
      cached: true,
      stale: true,
      deleted: true,
      sessions: 1,
      pages: 4,
      rebuilt: true,
    })
  })

  test('walks the keyboard again after a key the map says types something typed nothing', async () => {
    const host = fixture({appiumAnswers: true, ...JAPANESE})

    expect(
      await walksAgainAfter(
        host,
        liveKeyboard('romaji-letters', {}, () => Promise.resolve()),
      ),
    ).toEqual({
      cached: true,
      stale: true,
      deleted: true,
      sessions: 1,
      pages: 4,
      rebuilt: true,
    })
  })

  test('maps nothing when an earlier stage failed, so no session opens without Appium', async () => {
    const host = fixture({appiumAnswers: false, appiumInstalled: false})

    const prepared = await iosBackend(WAITS).prepare(host.context)

    expect({
      status: prepared.status,
      sessions: host.remote.mock.calls.length,
      written: existsSync(join(host.out, 'thumbjar-keys.json')),
    }).toEqual({status: 1, sessions: 0, written: false})
  })
})

describe('the Safari guard after the tips switch', () => {
  const WRITE = `xcrun simctl spawn ${UDID} defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true`
  const LIST = `xcrun simctl spawn ${UDID} launchctl list`
  const TERMINATE = `xcrun simctl terminate ${UDID} com.apple.mobilesafari`
  const OPEN = `open -a ${SIMULATOR_APP} --args -CurrentDeviceUDID ${UDID}`
  // The diagnostics a failed preparation takes list the processes too, after their screenshot: not the guard's.
  const guardCalls = (calls: readonly string[]) => {
    const shot = calls.findIndex((call) => call.includes('simctl io'))
    return (shot < 0 ? calls : calls.slice(0, shot)).filter(
      (call) =>
        call === WRITE ||
        call === LIST ||
        call === TERMINATE ||
        call === OPEN ||
        call.startsWith('xcode-select'),
    )
  }
  // Measured: `simctl terminate` after Safari exited (scratch run 50326666037, en-US).
  const ABSENT =
    'An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=3):\nSimulator device failed to terminate com.apple.mobilesafari.\nfound nothing to terminate\nUnderlying error (domain=NSPOSIXErrorDomain, code=3):\n\tThe request to terminate "com.apple.mobilesafari" failed. found nothing to terminate\n\tfound nothing to terminate\n'

  test('stops a Safari that is listed with a live PID, after the write and before Simulator.app', async () => {
    const host = fixture({
      appiumAnswers: true,
      processes: {stdout: LIVE_SAFARI_LIST},
    })
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })
    expect(guardCalls(host.calls)).toEqual([
      WRITE,
      LIST,
      TERMINATE,
      'xcode-select -p',
      OPEN,
    ])
  })

  test('runs both commands with the simctl bounds and the run’s signal', async () => {
    const host = fixture({
      appiumAnswers: true,
      processes: {stdout: LIVE_SAFARI_LIST},
    })
    await iosBackend(WAITS).prepare(host.context)
    const bound = {
      seconds: 300,
      killAfter: 5,
      signal: host.context.signal,
    }
    expect({
      list: host.bounds[LIST],
      terminate: host.bounds[TERMINATE],
    }).toEqual({list: bound, terminate: bound})
  })

  test('stops nothing when Safari is not listed', async () => {
    const host = fixture({appiumAnswers: true})
    expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
    expect(guardCalls(host.calls)).toEqual([
      WRITE,
      LIST,
      'xcode-select -p',
      OPEN,
    ])
  })

  test('stops nothing when the list after an earlier terminate shows the Safari row gone', async () => {
    const host = fixture({
      appiumAnswers: true,
      processes: {stdout: TERMINATED_SAFARI_LIST},
    })
    expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
    expect(host.calls).not.toContain(TERMINATE)
  })

  test('stops nothing for a Safari row with a `-` PID', async () => {
    const host = fixture({
      appiumAnswers: true,
      processes: {
        stdout: `${NO_SAFARI_LIST}-\t0\tUIKitApplication:com.apple.mobilesafari[7c17][rb-legacy]\n`,
      },
    })
    expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
    expect(host.calls).not.toContain(TERMINATE)
  })

  test('stops nothing for WebKit daemons alone', async () => {
    const host = fixture({
      appiumAnswers: true,
      processes: {
        stdout:
          'PID\tStatus\tLabel\n-\t0\tcom.apple.webkit.webpushd\n-\t0\tcom.apple.webkit.adattributiond\n812\t0\tcom.apple.webkit.networking\n',
      },
    })
    expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)
    expect(host.calls).not.toContain(TERMINATE)
  })

  test.each([
    [
      'a non-zero status',
      {status: 1, stderr: 'Unable to boot'},
      'status 1: Unable to boot',
    ],
    ['a status 3', {status: 3, stderr: ''}, 'status 3'],
  ])(
    'fails naming the list, and runs nothing after it, on %s',
    async (_, processes, text) => {
      const host = fixture({appiumAnswers: true, processes})
      const prepared = await iosBackend(WAITS).prepare(host.context)
      expect(prepared.status).toBe(1)
      expect(prepared.failure).toContain(
        'PREP FAILED: `xcrun simctl spawn <udid> launchctl list` exited with ',
      )
      expect(prepared.failure).toContain(text)
      expect(guardCalls(host.calls)).toEqual([WRITE, LIST])
    },
  )

  test('fails when the list timed out, naming the command, and runs nothing after it', async () => {
    const host = fixture({
      appiumAnswers: true,
      processes: {status: 124, stderr: 'timed out after 300 s'},
    })
    const prepared = await iosBackend(WAITS).prepare(host.context)
    expect({status: prepared.status, failure: prepared.failure}).toEqual({
      status: 1,
      failure:
        'PREP FAILED: `xcrun simctl spawn <udid> launchctl list` exited with status 124: timed out after 300 s',
    })
    expect(guardCalls(host.calls)).toEqual([WRITE, LIST])
  })

  test.each([
    ['nothing at all', ''],
    ['a list with no header', '-\t0\tcom.apple.progressd\n'],
    ['some other text', 'launchctl: unknown subcommand\n'],
  ])('fails on unrecognised list output: %s', async (_, stdout) => {
    const host = fixture({appiumAnswers: true, processes: {stdout}})
    const prepared = await iosBackend(WAITS).prepare(host.context)
    expect({status: prepared.status, failure: prepared.failure}).toEqual({
      status: 1,
      failure:
        'PREP FAILED: `xcrun simctl spawn <udid> launchctl list` printed unrecognised launchctl list output',
    })
    expect(guardCalls(host.calls)).toEqual([WRITE, LIST])
  })

  test('does not list when the write failed', async () => {
    const host = fixture({appiumAnswers: true, tipsStatus: 1})
    expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(1)
    expect(guardCalls(host.calls)).toEqual([WRITE])
  })

  test.each([
    ['status 0', {status: 0, stderr: ''}],
    [
      'status 3 with “found nothing to terminate”, in any case',
      {status: 3, stderr: ABSENT},
    ],
  ])('goes on after a terminate with %s', async (_, terminate) => {
    const host = fixture({
      appiumAnswers: true,
      processes: {stdout: LIVE_SAFARI_LIST},
      terminate,
    })
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
      status: 0,
      ranOn: host.ranOn,
    })
    expect(guardCalls(host.calls)).toEqual([
      WRITE,
      LIST,
      TERMINATE,
      'xcode-select -p',
      OPEN,
    ])
  })

  test.each([
    [
      'status 3 with other stderr',
      {status: 3, stderr: 'Invalid device state'},
      'status 3: Invalid device state',
    ],
    ['status 3 with no stderr', {status: 3, stderr: ''}, 'status 3'],
    [
      'status 1',
      {status: 1, stderr: 'Unable to terminate'},
      'status 1: Unable to terminate',
    ],
    [
      'status 1 that says “found nothing to terminate”',
      {status: 1, stderr: ABSENT},
      'status 1: ',
    ],
    [
      'a timeout',
      {status: 124, stderr: 'timed out after 300 s'},
      'status 124: timed out after 300 s',
    ],
  ])(
    'fails naming the terminate on %s, and starts nothing after it',
    async (_, terminate, text) => {
      const host = fixture({
        appiumAnswers: true,
        processes: {stdout: LIVE_SAFARI_LIST},
        terminate,
      })
      const prepared = await iosBackend(WAITS).prepare(host.context)
      expect(prepared.status).toBe(1)
      expect(prepared.failure).toContain(
        'PREP FAILED: `xcrun simctl terminate <udid> com.apple.mobilesafari` exited with ',
      )
      expect(prepared.failure).toContain(text)
      expect(guardCalls(host.calls)).toEqual([WRITE, LIST, TERMINATE])
    },
  )

  test.each([
    ['the list', 'launchctl', [WRITE]],
    ['the terminate', 'terminate', [WRITE, LIST]],
  ])(
    'ends the preparation as a stop does when the run is stopped during %s',
    async (_, word, before) => {
      const host = fixture({
        appiumAnswers: true,
        processes: {stdout: LIVE_SAFARI_LIST},
      })
      const stop = new AbortController()
      const prepare = iosBackend(WAITS).prepare({
        ...host.context,
        signal: stop.signal,
        execute: (command, args, options) => {
          if (args[1] === word || args[3] === word) {
            stop.abort(new Error('the run was stopped'))
            return Promise.reject(options.signal?.reason)
          }
          return host.context.execute(command, args, options)
        },
      })
      await expect(prepare).rejects.toThrow('the run was stopped')
      expect(guardCalls(host.calls)).toEqual(before)
    },
  )
})

describe('the diagnostics a failed iOS preparation leaves', () => {
  beforeEach(() => {
    vi.spyOn(performance, 'now').mockReturnValue(0)
  })

  function diagnosticsDeadline() {
    const deadline = new AbortController()
    const timeout = AbortSignal.timeout
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) =>
      milliseconds === 60_000 ? deadline.signal : timeout(milliseconds),
    )
    return deadline
  }

  test('keeps early log output when the screenshot takes the entire shared deadline', async () => {
    const host = fixture({appiumAnswers: true, tipsStatus: 1})
    const deadline = diagnosticsDeadline()

    await iosBackend(WAITS).prepare({
      ...host.context,
      execute: (command, args, options) => {
        if (options.signal?.aborted) {
          return Promise.reject(options.signal.reason)
        }
        if (args[1] === 'io') {
          setImmediate(() => setImmediate(() => deadline.abort()))
          return new Promise((_, reject) => {
            options.signal!.addEventListener('abort', () =>
              reject(options.signal!.reason),
            )
          })
        }
        return host.context.execute(command, args, options)
      },
    })

    expect(readFileSync(join(host.out, 'prep-log.ndjson'), 'utf8')).toBe(
      'log said something\nlog said more\n',
    )
    const notes = readFileSync(join(host.out, 'prep-diagnostics.txt'), 'utf8')
    expect(notes.trimEnd().split('\n')).toEqual([
      'prep-failure.png not captured: deadline after 60s (elapsed 0.000s)',
      'prep-processes.txt ok (elapsed 0.000s)',
      'prep-log.ndjson ok (elapsed 0.000s, first output 0.000s)',
    ])
  })

  test.each(['deadline', 'stop'])(
    'the shared %s reaches all three captures and preparation waits for them to settle',
    async (cause) => {
      const host = fixture({appiumAnswers: true, tipsStatus: 1})
      const deadline = diagnosticsDeadline()
      const stop = new AbortController()
      const signals = new Set<AbortSignal>()
      const settled: string[] = []
      const prepared = await iosBackend(WAITS).prepare({
        ...host.context,
        signal: stop.signal,
        execute: (command, args, options) => {
          const capture = args[1] === 'io' ? 'screenshot' : args[3]
          if (
            capture !== 'screenshot' &&
            capture !== 'launchctl' &&
            capture !== 'log'
          ) {
            return host.context.execute(command, args, options)
          }
          const signal = options.signal!
          signals.add(signal)
          signal.throwIfAborted()
          if (capture === 'screenshot') {
            setImmediate(() => {
              vi.mocked(performance.now).mockReturnValue(1250)
              if (cause === 'deadline') {
                deadline.abort()
              } else {
                stop.abort(new Error('run stopped'))
              }
            })
          }
          if (capture === 'log') {
            vi.mocked(performance.now).mockReturnValue(250)
            options.stdout!(Buffer.from('early\n'))
            vi.mocked(performance.now).mockReturnValue(500)
            options.stdout!(Buffer.from('partial'))
          }
          return new Promise((_, reject) => {
            signal.addEventListener('abort', () => {
              setImmediate(() => {
                settled.push(capture)
                reject(signal.reason)
              })
            })
          })
        },
      })

      expect(prepared.failure).toMatch(/^PREP FAILED: `xcrun simctl spawn/)
      expect(signals.size).toBe(1)
      expect(settled).toEqual(['screenshot', 'launchctl', 'log'])
      expect(readFileSync(join(host.out, 'prep-log.ndjson'), 'utf8')).toBe(
        'early\npartial',
      )
      const reason = cause === 'deadline' ? 'deadline after 60s' : 'run stopped'
      expect(
        readFileSync(join(host.out, 'prep-diagnostics.txt'), 'utf8')
          .trimEnd()
          .split('\n'),
      ).toEqual([
        `prep-failure.png not captured: ${reason} (elapsed 1.250s)`,
        `prep-processes.txt not captured: ${reason} (elapsed 1.250s)`,
        `prep-log.ndjson not captured: ${reason} (elapsed 1.250s, first output 0.250s)`,
      ])
    },
  )

  test('takes a screenshot, the simulator’s process list and its Safari and inspector log, so a failed attach can be read from the artifacts', async () => {
    // The Dec 14 prep failures left no picture of the simulator and nothing of its own log, so "the remote
    // debugger did not return any connected web applications" had nothing to read it by. These three give the
    // artifacts something to tell Safari never launching from Safari never registering with webinspectord by.
    const host = fixture({appiumAnswers: true, tipsStatus: 1})

    const prepared = await iosBackend(WAITS).prepare(host.context)

    expect({
      failure: prepared.failure,
      // The `--start` the next test pins; here it reads as `<start>` so a capture taken over a second boundary
      // does not fail the shape this one is about.
      captures: host.calls
        .filter(
          (call) =>
            call.includes('simctl io') ||
            call.includes('launchctl') ||
            call.includes('log show'),
        )
        .map((call) =>
          call.replace(/--start \S+ \S+ --style/, '--start <start> --style'),
        ),
      files: host.files([
        'prep-failure.png',
        'prep-processes.txt',
        'prep-log.ndjson',
        'prep-diagnostics.txt',
      ]),
      notes: host.phases.filter((line) =>
        line.startsWith('device: prep diagnostics'),
      ),
    }).toEqual({
      failure:
        'PREP FAILED: `xcrun simctl spawn <udid> defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true` exited with status 1: the domain/default pair does not exist',
      captures: [
        `xcrun simctl io ${UDID} screenshot ${join(host.out, 'prep-failure.png')}`,
        `xcrun simctl spawn ${UDID} launchctl list`,
        `xcrun simctl spawn ${UDID} log show --start <start> --style ndjson --info --debug --predicate process == "webinspectord" OR process == "MobileSafari" OR process == "com.apple.WebKit.WebContent"`,
      ],
      files: [
        'prep-failure.png',
        'prep-processes.txt',
        'prep-log.ndjson',
        'prep-diagnostics.txt',
      ],
      notes: [
        'device: prep diagnostics, prep-failure.png ok (elapsed 0.000s)',
        'device: prep diagnostics, prep-processes.txt ok (elapsed 0.000s)',
        'device: prep diagnostics, prep-log.ndjson ok (elapsed 0.000s, first output 0.000s)',
      ],
    })
    expect(
      readFileSync(join(host.out, 'prep-diagnostics.txt'), 'utf8'),
    ).toEqual(
      'prep-failure.png ok (elapsed 0.000s)\nprep-processes.txt ok (elapsed 0.000s)\nprep-log.ndjson ok (elapsed 0.000s, first output 0.000s)\n',
    )
  })

  test('asks the log for the window the preparation ran in, which no log stream on a runner could have followed', async () => {
    const host = fixture({appiumAnswers: true, tipsStatus: 1})
    const before = Date.now()

    await iosBackend(WAITS).prepare(host.context)

    const start = /--start (\S+ \S+) --style/.exec(
      host.calls.find((call) => call.includes('log show'))!,
    )?.[1]
    // Marked when the preparation started, not when it failed, so the log covers the attach that failed in it.
    expect({
      shape: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\+0000$/.test(start ?? ''),
      covers:
        Date.parse(`${start!.replace(' ', 'T').replace('+0000', 'Z')}`) <=
        before,
    }).toEqual({shape: true, covers: true})
  })

  test('notes a capture that failed and keeps the other two, rather than letting one failure take the rest', async () => {
    const host = fixture({
      appiumAnswers: true,
      tipsStatus: 1,
      prepDiagnostics: {
        'prep-processes.txt': {
          status: 72,
          stderr: 'spawn failed\nand said more',
        },
      },
    })

    await iosBackend(WAITS).prepare(host.context)

    expect({
      notes: host.phases.filter((line) =>
        line.startsWith('device: prep diagnostics'),
      ),
      files: host.files(['prep-failure.png', 'prep-log.ndjson']),
    }).toEqual({
      notes: [
        'device: prep diagnostics, prep-failure.png ok (elapsed 0.000s)',
        'device: prep diagnostics, prep-processes.txt rc=72: spawn failed (elapsed 0.000s)',
        'device: prep diagnostics, prep-log.ndjson ok (elapsed 0.000s, first output 0.000s)',
      ],
      files: ['prep-failure.png', 'prep-log.ndjson'],
    })
  })

  test('notes a capture whose output the out directory would not take, rather than letting that write end the run', async () => {
    // The write happens on the child's output, outside the promise the capture awaits. An out directory that
    // filled while `launchctl list` printed used to throw where nothing caught it, ending the whole run
    // before the preparation had returned its reason and before the run shut the simulator down.
    const host = fixture({
      appiumAnswers: true,
      tipsStatus: 1,
      prepDiagnostics: {'prep-processes.txt': {unwritable: true}},
    })

    const prepared = await iosBackend(WAITS).prepare(host.context)

    expect({
      failure: prepared.failure?.startsWith('PREP FAILED: `xcrun simctl spawn'),
      // The write's own message names the path, which the temporary out directory makes different every run.
      notes: readFileSync(join(host.out, 'prep-diagnostics.txt'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => line.replace(/not captured: .*/, 'not captured')),
    }).toEqual({
      failure: true,
      notes: [
        'prep-failure.png ok (elapsed 0.000s)',
        'prep-processes.txt not captured',
        'prep-log.ndjson ok (elapsed 0.000s, first output 0.000s)',
      ],
    })
  })

  test('never replaces the preparation’s own reason with a capture’s, and fails the run with the reason all the same', async () => {
    const host = fixture({
      appiumAnswers: false,
      appiumInstalled: false,
      prepDiagnostics: {
        'prep-failure.png': {status: 1, stderr: 'device not booted'},
        'prep-processes.txt': {status: 1},
        'prep-log.ndjson': {status: 1},
      },
    })

    const prepared = await iosBackend(WAITS).prepare(host.context)

    const failure = `PREP FAILED: nothing answers http://127.0.0.1:4723/status and there is no Appium at ${host.appium}, so thumbjar cannot drive Safari on the simulator. Install it with \`thumbjar setup ios\`, or start an Appium server with the XCUITest driver on port 4723 yourself.`
    expect({
      prepared,
      notes: readFileSync(join(host.out, 'prep-diagnostics.txt'), 'utf8'),
    }).toEqual({
      prepared: {status: 1, failure, timing: [failure]},
      notes:
        'prep-failure.png rc=1: device not booted (elapsed 0.000s)\nprep-processes.txt rc=1 (elapsed 0.000s)\nprep-log.ndjson rc=1 (elapsed 0.000s, no output)\n',
    })
  })

  test('notes a capture the run’s stop reached, and still fails with the preparation’s reason', async () => {
    const host = fixture({
      appiumAnswers: true,
      tipsStatus: 1,
      prepDiagnostics: {
        'prep-log.ndjson': {throws: 'This operation was aborted'},
      },
    })

    const prepared = await iosBackend(WAITS).prepare(host.context)

    expect({
      failure: prepared.failure?.startsWith('PREP FAILED: `xcrun simctl spawn'),
      notes: readFileSync(join(host.out, 'prep-diagnostics.txt'), 'utf8'),
    }).toEqual({
      failure: true,
      notes:
        'prep-failure.png ok (elapsed 0.000s)\nprep-processes.txt ok (elapsed 0.000s)\nprep-log.ndjson not captured: This operation was aborted (elapsed 0.000s, no output)\n',
    })
  })

  test('keeps the preparation’s failure when the run is stopped while the notes are logged', async () => {
    const host = fixture({appiumAnswers: true, tipsStatus: 1})
    // A run stopped between the reason and the notes: `log` rejects from then on, as the run's own does.
    let stopped = false
    const context = {
      ...host.context,
      log: (message: string) => {
        if (stopped) {
          return Promise.reject(new Error('This operation was aborted'))
        }
        stopped = message.startsWith('PREP FAILED')
        host.phases.push(message)
        return Promise.resolve()
      },
    }

    const prepared = await iosBackend(WAITS).prepare(context)

    // The failure the stage found, not a rejected preparation, and the notes are in the out directory anyway.
    expect({
      prepared,
      notes: readFileSync(join(host.out, 'prep-diagnostics.txt'), 'utf8'),
    }).toEqual({
      prepared: {
        status: 1,
        failure:
          'PREP FAILED: `xcrun simctl spawn <udid> defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true` exited with status 1: the domain/default pair does not exist',
        timing: [
          'PREP FAILED: `xcrun simctl spawn <udid> defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true` exited with status 1: the domain/default pair does not exist',
        ],
      },
      notes:
        'prep-failure.png ok (elapsed 0.000s)\nprep-processes.txt ok (elapsed 0.000s)\nprep-log.ndjson ok (elapsed 0.000s, first output 0.000s)\n',
    })
  })

  test('leaves no diagnostics behind a preparation that succeeded, which the run’s own screenshot after the tests covers', async () => {
    const host = fixture({appiumAnswers: true})
    const commands = vi.spyOn(host.context, 'execute')

    expect((await iosBackend(WAITS).prepare(host.context)).status).toBe(0)

    expect({
      files: host.files([
        'prep-failure.png',
        'prep-processes.txt',
        'prep-log.ndjson',
        'prep-diagnostics.txt',
      ]),
      captures: commands.mock.calls.filter(
        ([, args, options]) =>
          args[1] === 'io' ||
          args[3] === 'log' ||
          (args[3] === 'launchctl' && options.stdout !== undefined),
      ),
    }).toEqual({files: [], captures: []})
  })
})

describe('the iOS device check', () => {
  test('finds a simulator simctl still lists as booted, and writes its verdict to timing.txt', async () => {
    const host = fixture({booted: true})
    expect({
      checked: await iosBackend(WAITS).check(host.context),
      timing: host.timing(),
    }).toEqual({
      checked: {text: 'device', ok: true},
      timing: ['CHECKED device'],
    })
  })

  test('marks the simulator lost when simctl no longer lists it as booted', async () => {
    const host = fixture({booted: false})
    expect({
      checked: await iosBackend(WAITS).check(host.context),
      timing: host.timing(),
    }).toEqual({checked: {text: 'lost', ok: false}, timing: ['CHECKED lost']})
  })

  test('records no verdict, and says so, when simctl itself does not answer', async () => {
    const host = fixture({listStatus: 72})
    expect({
      checked: await iosBackend(WAITS).check(host.context),
      timing: host.timing(),
    }).toEqual({checked: {text: 'unchecked', ok: false}, timing: []})
  })
})

describe('the iOS diagnostics', () => {
  test('takes a screenshot of the simulator after the tests', async () => {
    const host = fixture()
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 0)
    expect({
      calls: host.calls,
      phases: host.phases,
    }).toEqual({
      calls: [
        `xcrun simctl io ${UDID} screenshot ${join(host.out, 'final.png')}`,
      ],
      phases: [],
    })
  })

  test('says so when the screenshot fails, as a simulator that died leaves', async () => {
    const host = fixture({screenshotStatus: 1})
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 1)
    expect(host.phases).toEqual(['diagnostics after the tests rc=1'])
  })

  test('marks a failed test stage whose Appium opened no session, so the run retries it once', async () => {
    const host = fixture()
    host.recordCalls([{}, {}])
    host.appiumLog(NO_SESSION)
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 1)
    expect(host.timing()).toEqual(['PREP NO_SESSION'])
  })

  test('leaves a failed test stage whose Appium opened a session, as one that faulted on the keyboard is', async () => {
    const host = fixture()
    host.recordCalls([{taps: []}])
    host.appiumLog(SESSION)
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 1)
    expect(host.timing()).toEqual([])
  })

  test('leaves a stage whose Appium is the developer’s own, which leaves no log here to read', async () => {
    const host = fixture()
    host.recordCalls([{}])
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 1)
    expect(host.timing()).toEqual([])
  })

  test('leaves a failed test stage in which a test typed, and a stage that passed', async () => {
    const typed = fixture()
    typed.recordCalls([
      {
        outcome: 'failed',
        state: 'page-exception',
        taps: [{keys: ['k', 'y', 'o'], events: []}],
      },
    ])
    typed.appiumLog(NO_SESSION)
    await iosBackend(WAITS).diagnostics(typed.context, typed.context.signal, 1)
    const passed = fixture()
    passed.recordCalls([{}])
    passed.appiumLog(NO_SESSION)
    await iosBackend(WAITS).diagnostics(
      passed.context,
      passed.context.signal,
      0,
    )
    expect([typed.timing(), passed.timing()]).toEqual([[], []])
  })
})

/** A keyboard on `start` whose taps go through `tapAt`, with the field's text as its input, as a step sees it. */
function liveKeyboard(
  start: string,
  extra: Record<string, string> = {},
  tapAt?: IosTypingSession['tapAt'],
): IosTypingSession {
  const {session} = simulator(start, {extra})
  return {
    source: () => session.source(),
    tapAt: tapAt ?? ((x, y) => session.tapAt(x, y)),
    input: async () => ({
      text: await session.fieldValue(),
      events: [],
      keydowns: [],
    }),
    composing: () => session.composing(),
  }
}

/**
 * A prepare that walks and caches the map, a `.type` step typing through it on the keyboard `live` shows, and
 * the prepare after that one: what the step made of the map, whether the cache it invalidated went, and whether
 * the next prepare walked the keyboard again and left a map of its four pages behind.
 */
async function walksAgainAfter(
  host: ReturnType<typeof fixture>,
  live: IosTypingSession,
) {
  expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
    status: 0,
    ranOn: host.ranOn,
  })
  const map = readKeyMap(join(host.out, 'thumbjar-keys.json'))!
  const cached = existsSync(map.cacheFile!)
  const stale = await typeIosText(
    live,
    map,
    'q',
    () => {},
    // How a step on the simulator invalidates a map it found stale, from src/ios/typing.ts.
    () => {
      invalidateKeyMap(map.cacheFile, iosKeyMapDirectory())
    },
  ).then(
    () => false,
    (error: unknown) => error instanceof StaleKeyMapError,
  )
  const deleted = !existsSync(map.cacheFile!)
  host.remote.mockClear()
  host.onPages(['romaji-letters'])

  expect(await iosBackend(WAITS).prepare(host.context)).toEqual({
    status: 0,
    ranOn: host.ranOn,
  })

  const walked: KeyMap | undefined = readKeyMap(
    join(host.out, 'thumbjar-keys.json'),
  )
  return {
    cached,
    stale,
    deleted,
    sessions: host.remote.mock.calls.length,
    pages: walked?.pages.length,
    // The walk filled the cache the run after this one reads back, so only the one walk pays for it.
    rebuilt: existsSync(map.cacheFile!),
  }
}

type Fixture = {
  keyboard?: string
  /**
   * What the simulator's `AppleKeyboards` holds, English and emoji unless given. `null` is a plutil that
   * cannot read it, as it cannot on a device whose plist has no such key.
   */
  keyboards?: readonly string[] | null
  appiumAnswers?: boolean
  appiumInstalled?: boolean
  /** Whether the installed Appium can be run at all: `false` makes it a file with no execute bit. */
  appiumRuns?: boolean
  simulatorApp?: boolean
  /** What `simctl spawn defaults write` of Safari's TipKit switch exits with, `0` unless given. */
  tipsStatus?: number
  /**
   * What `simctl spawn launchctl list` answers the Safari guard with: {@link NO_SAFARI_LIST} exiting 0 unless given.
   * `throws` is what `execute` rejects with, as it does for a stopped run.
   */
  processes?: {
    status?: number
    stdout?: string
    stderr?: string
    throws?: string
  }
  /** What `simctl terminate` of Safari exits with and prints, nothing and `0` unless given. */
  terminate?: {status?: number; stderr?: string}
  /**
   * What each of the prep-failure diagnostics exits with, keyed by the file it writes, `0` unless given.
   * `throws` is what `execute` itself rejects with, as it does once the run's stop or the shared deadline
   * reached the capture rather than the child. `unwritable` takes the capture's own file away while the
   * child runs, so writing its output throws, as it does on a runner whose disk filled.
   */
  prepDiagnostics?: Record<
    string,
    {status?: number; stderr?: string; throws?: string; unwritable?: boolean}
  >
  booted?: boolean
  listStatus?: number
  screenshotStatus?: number
  /** The keyboard pages the simulated Safari session shows, the globe moving through them. */
  pages?: Page[]
  /** When the key map page's field comes up in the simulated Safari, with the navigation unless given. */
  field?: FieldLoad
  /** What Appium answers `/status` with, {@link STATUS} unless given. */
  status?: unknown
  /** The XCUITest driver `thumbjar setup ios` installed, with this version, when given. */
  driverInstalled?: string
}

/**
 * The stage context and the tools around it: `calls` holds each command the stages ran, `started` the children
 * they spawned, and `phases` and `timing` what they logged.
 */
function fixture(given: Fixture = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-ios-')))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  const out = join(directory, 'out')
  mkdirSync(out)
  const home = join(directory, 'home')
  const appium = join(home, '.thumbjar/appium/node_modules/.bin/appium')
  if (given.appiumInstalled) {
    mkdirSync(join(home, '.thumbjar/appium/node_modules/.bin'), {
      recursive: true,
    })
    writeFileSync(appium, '#!/bin/sh\n')
    chmodSync(appium, given.appiumRuns === false ? 0o644 : 0o755)
  }
  if (given.driverInstalled !== undefined) {
    const driver = join(
      home,
      '.thumbjar/appium/home/node_modules/appium-xcuitest-driver',
    )
    mkdirSync(driver, {recursive: true})
    writeFileSync(
      join(driver, 'package.json'),
      JSON.stringify({
        name: 'appium-xcuitest-driver',
        version: given.driverInstalled,
      }),
    )
  }
  vi.stubEnv('HOME', home)
  // The key map stage reads the simulator's runtime and keyboards with plutil on PATH, and walks its keyboard
  // in a Safari session, so both are the fixture's own and no test reaches a real simulator.
  const fakePlutil = (body: string) => {
    writeFileSync(join(directory, 'plutil'), `#!/bin/sh\n${body}\n`)
    chmodSync(join(directory, 'plutil'), 0o755)
  }
  const keyboards = given.keyboards ?? [
    'en_US@sw=QWERTY;hw=Automatic',
    'emoji@sw=Emoji',
  ]
  let identifier: string | null
  const setDeviceType = (deviceType: string | null) => {
    identifier = deviceType
    fakePlutil(
      [
        'if [ "$1" = -convert ]; then cat; exit 0; fi',
        'case "$2" in',
        `  runtime) echo com.apple.CoreSimulator.SimRuntime.${RUNTIME} ;;`,
        deviceType === null
          ? '  deviceType) exit 1 ;;'
          : `  deviceType) echo '${deviceType}' ;;`,
        `  AppleKeyboards) echo '${JSON.stringify(keyboards)}' ;;`,
        '  *) exit 1 ;;',
        'esac',
      ].join('\n'),
    )
  }
  setDeviceType(IPHONE_17)
  vi.stubEnv('PATH', `${directory}:${process.env.PATH}`)
  const defaultPages: Page[] =
    given.keyboard === 'ja-JP'
      ? ['english-letters', 'romaji-letters']
      : ['english-letters']
  let safari = fakeSafari(given.pages ?? defaultPages, given.field)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    remote.mockReset()
  })
  // The server answers only when the fixture says it does, so no test reaches a real port 4723. One the stage
  // started answers from then on, as a real Appium does once it is listening.
  let answering = given.appiumAnswers === true
  vi.stubGlobal('fetch', () =>
    answering
      ? Promise.resolve(
          new Response(JSON.stringify(given.status ?? STATUS), {status: 200}),
        )
      : Promise.reject(new Error('ECONNREFUSED')),
  )
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const calls: string[] = []
  /** The bounds and signal each command was given, by the command line `calls` holds. */
  const bounds: Record<string, unknown> = {}
  const started: string[] = []
  const startedHomes: (string | undefined)[] = []
  const kept: ChildProcess[] = []
  const phases: string[] = []
  /** Every command the stages had run by the time the first child was spawned, which is Appium's. */
  let beforeAppium: string[] | undefined
  // An Appium that never runs: the test only reads how it was started and that the run was handed it to stop.
  vi.spyOn(childProcesses, 'spawn').mockImplementation(((
    command: string,
    args: readonly string[],
    options?: {env?: NodeJS.ProcessEnv},
  ) => {
    if (command !== appium) {
      return realSpawn(command, args, options ?? {})
    }
    started.push([command, ...args].join(' '))
    startedHomes.push(options?.env?.APPIUM_HOME)
    beforeAppium ??= [...calls]
    // A binary with no execute bit is spawned for real, so the stage meets the `error` event Node emits for it.
    if (given.appiumRuns === false) {
      return realSpawn(command, [...args], {stdio: 'ignore', detached: true})
    }
    answering = true
    const child = new childProcesses.ChildProcess()
    Object.defineProperty(child, 'pid', {value: undefined})
    child.unref = () => child
    return child
  }) as typeof childProcesses.spawn)
  onTestFinished(() => {
    vi.restoreAllMocks()
  })
  const listed = {
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [
        {
          name: 'thumbjar',
          udid: UDID,
          state: given.booted === false ? 'Shutdown' : 'Booted',
          deviceTypeIdentifier: IPHONE_17,
        },
      ],
    },
  }
  const run: typeof execute = (command, args, options) => {
    const tool = command.split('/').at(-1)!
    const shown = [tool, ...args]
      .map((part) => (part === UDID ? UDID : part))
      .join(' ')
    if (tool === 'plutil') {
      const [action, key] = args
      calls.push(
        action === '-extract'
          ? `plutil ${action} ${key} ${args[2]} -o - ${args.at(-1)!.split('/').at(-1)}`
          : shown,
      )
      if (action === '-extract') {
        if (key === 'deviceType') {
          // A string root: `raw` prints it as it is, and the xml1 read of it cannot be converted to JSON.
          return Promise.resolve(
            args[2] === 'raw'
              ? {status: 0, stdout: `${identifier}\n`, stderr: ''}
              : {status: 1, stdout: '', stderr: 'unsupported root'},
          )
        }
        if (key === 'keyboard-audio') {
          // A boolean root, as the sounds plist holds it: the xml1 read wraps it in a plist document, as measured on
          // macOS 15.8.3. This device was not silenced by an earlier run, so it is not reused.
          return Promise.resolve({
            status: 0,
            stdout:
              '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<true/>\n</plist>\n',
            stderr: '',
          })
        }
        return Promise.resolve(
          given.keyboards === null
            ? {status: 1, stdout: '', stderr: 'no value at that key path'}
            : {status: 0, stdout: JSON.stringify(keyboards), stderr: ''},
        )
      }
      // The convert hands back what the extract wrote when that is an array or a dictionary, and refuses a scalar
      // root with plutil's own words and status, as measured on macOS 15.8.3.
      const text = typeof options.stdin === 'object' ? options.stdin.text : ''
      return Promise.resolve(
        typeof JSON.parse(text || 'null') === 'object' &&
          JSON.parse(text || 'null') !== null
          ? {status: 0, stdout: text, stderr: ''}
          : {
              status: 1,
              stdout:
                '<stdin>: invalid object in plist for destination format\n',
              stderr: '',
            },
      )
    }
    if (tool === 'defaults') {
      // `-dict-add` carries a plist fragment; the log says which key it wrote on which device.
      calls.push(
        args[2] === 'DevicePreferences'
          ? `defaults ${args[0]} ${args[1]} ${args[2]} ${args[4]} -dict-add`
          : shown,
      )
      return Promise.resolve({status: 0, stdout: '', stderr: ''})
    }
    calls.push(shown)
    bounds[shown] = options
    if (tool === 'xcode-select') {
      return Promise.resolve({status: 0, stdout: `${DEVELOPER}\n`, stderr: ''})
    }
    if (tool === 'pgrep') {
      return Promise.resolve({
        status: given.simulatorApp === false ? 1 : 0,
        stdout: '',
        stderr: '',
      })
    }
    if (args[1] === 'list' && args[2] === 'runtimes') {
      return Promise.resolve({
        status: 0,
        stdout: JSON.stringify(RUNTIMES),
        stderr: '',
      })
    }
    if (args[1] === 'list' && args[2] === 'devicetypes') {
      return Promise.resolve({
        status: 0,
        stdout: JSON.stringify(DEVICE_TYPES),
        stderr: '',
      })
    }
    if (args[1] === 'list') {
      return Promise.resolve(
        given.listStatus === undefined
          ? {status: 0, stdout: JSON.stringify(listed), stderr: ''}
          : {status: given.listStatus, stdout: '', stderr: ''},
      )
    }
    if (args[3] === 'defaults') {
      return Promise.resolve({
        status: given.tipsStatus ?? 0,
        stdout: '',
        stderr:
          given.tipsStatus === undefined
            ? ''
            : 'the domain/default pair does not exist',
      })
    }
    if (args[1] === 'io') {
      // The screenshot after the tests and the one a failed preparation takes are the same call on different
      // files, so the fixture answers each from the file it writes.
      const failing = args.at(-1)!.endsWith('prep-failure.png')
      const told = failing
        ? given.prepDiagnostics?.['prep-failure.png']
        : undefined
      if (failing) {
        if (told?.throws !== undefined) {
          return Promise.reject(new Error(told.throws))
        }
        if ((told?.status ?? 0) === 0) {
          writeFileSync(args.at(-1)!, 'PNG')
        }
        return Promise.resolve({
          status: told?.status ?? 0,
          stdout: '',
          stderr: told?.stderr ?? '',
        })
      }
      return Promise.resolve({
        status: given.screenshotStatus ?? 0,
        stdout: '',
        stderr: '',
      })
    }
    // The Safari guard reads the answer; the diagnostics hand `execute` a callback for it instead.
    if (args[3] === 'launchctl' && options.stdout === undefined) {
      const told = given.processes
      if (told?.throws !== undefined) {
        return Promise.reject(new Error(told.throws))
      }
      return Promise.resolve({
        status: told?.status ?? 0,
        stdout: told?.stdout ?? NO_SAFARI_LIST,
        stderr: told?.stderr ?? '',
      })
    }
    if (args[1] === 'terminate') {
      return Promise.resolve({
        status: given.terminate?.status ?? 0,
        stdout: '',
        stderr: given.terminate?.stderr ?? '',
      })
    }
    if (args[3] === 'launchctl' || args[3] === 'log') {
      const file = args[3] === 'log' ? 'prep-log.ndjson' : 'prep-processes.txt'
      const told = given.prepDiagnostics?.[file]
      if (told?.throws !== undefined) {
        return Promise.reject(new Error(told.throws))
      }
      if (told?.unwritable === true) {
        // A directory where the capture's file was: writing a chunk to it throws, as it does once the disk
        // the out directory is on has no room left.
        rmSync(join(out, file))
        mkdirSync(join(out, file))
      }
      return new Promise((resolve) => {
        // As a real child's output arrives: on the event loop, after `execute` has answered with the promise
        // the capture awaits, so a listener that throws on a chunk throws outside that promise. More than one
        // chunk, as a log of a whole preparation window arrives in, so a capture whose first write failed is
        // asked to write again.
        setImmediate(() => {
          if ((told?.status ?? 0) === 0) {
            options.stdout?.(Buffer.from(`${args[3]} said something\n`))
            options.stdout?.(Buffer.from(`${args[3]} said more\n`))
          }
          if (told?.stderr !== undefined) {
            options.stderr?.(Buffer.from(told.stderr))
          }
        })
        // The child settles after its output either way, as one whose reader threw does.
        setImmediate(() =>
          resolve({
            status: told?.status ?? 0,
            stdout: '',
            stderr: told?.stderr ?? '',
          }),
        )
      })
    }
    return Promise.resolve({status: 0, stdout: '', stderr: ''})
  }
  const context: StageContext = {
    out,
    keyboard: given.keyboard ?? 'en-US',
    pageUrl: 'http://localhost:8765/editor.html',
    booted: 1700000000,
    reused: false,
    env: {THUMBJAR_IOS_UDID: UDID, THUMBJAR_IOS_VERSION: '26.2'},
    signal: AbortSignal.timeout(20_000),
    execute: run,
    output: () => {},
    errors: () => {},
    log: (message) => {
      phases.push(message)
      return Promise.resolve()
    },
    timing: (line) =>
      writeFileSync(join(out, 'timing.txt'), `${line}\n`, {flag: 'a'}),
    keep: (child) => {
      kept.push(child)
      return {exited: false}
    },
  }
  return {
    out,
    appium,
    /** What the fixture's prepared simulator runs, as simctl, its keyboards and Appium's `/status` say. */
    ranOn: {
      os: 'iOS 26.2',
      build: '23C54',
      model: 'iPhone 17',
      keyboard: keyboards.join(' '),
      appium: '4.0.0',
    },
    calls,
    bounds,
    started,
    startedHomes,
    home,
    kept,
    phases,
    context,
    remote,
    fakePlutil,
    setDeviceType,
    /** The Safari session the key map stage walks in, replaced by a test that needs another keyboard. */
    get safari() {
      return safari
    },
    /** A Safari session over `pages`, in place of the fixture's own. */
    onPages: (pages: Page[]) => {
      safari = fakeSafari(pages)
      return safari
    },
    /** Where a walked map is cached for the fixture's default iPhone. */
    cacheFile: (runtime: string, keyboard: string, layout: string) =>
      join(
        home,
        '.thumbjar',
        `${runtime}.thumbjar-keys-v5-${IPHONE_17}-${keyboard}-${layout}.json`,
      ),
    /** The simulator's global preferences, which the key count is read from. */
    preferences: join(
      home,
      'Library/Developer/CoreSimulator/Devices',
      UDID,
      'data/Library/Preferences/.GlobalPreferences.plist',
    ),
    calledBeforeAppium: () => beforeAppium ?? [],
    timing: () =>
      existsSync(join(out, 'timing.txt'))
        ? readFileSync(join(out, 'timing.txt'), 'utf8')
            .trimEnd()
            .split('\n')
            .map((line) => line.replace(/ at \d+$/, ''))
        : [],
    /** The calls the test stage left, as `calls.jsonl` holds them. */
    recordCalls: (calls: Array<Partial<CallRecord>>) =>
      writeFileSync(
        join(out, CALLS_FILE),
        calls
          .map(
            (call) =>
              `${JSON.stringify({
                version: RECORD_VERSION,
                id: 'call',
                name: 'Scenario: kyou converts',
                started: 1,
                ended: 2,
                platform: 'ios',
                keyboard: 'ja-JP',
                outcome: 'driver fault',
                state: 'faulted',
                artifacts: [],
                ...call,
              })}\n`,
          )
          .join(''),
      ),
    /** The log an Appium this run started leaves; a run that starts none leaves the file absent. */
    appiumLog: (text: string) => writeFileSync(join(out, 'appium.log'), text),
    /** Which of `names` the out directory holds, in the order given. */
    files: (names: string[]) =>
      names.filter((name) => existsSync(join(out, name))),
  }
}

/**
 * When Safari has the key map page's field on screen. The XCUITest driver returns `POST /url` on a page-load
 * deadline of its own whether or not the page loaded, so a navigation can answer before the field is there,
 * and one whose page never loads answers all the same. `session lost` is the other way a wait for the field
 * ends: not a page that stayed empty, but a failure the wait carries a reason of its own for.
 */
type FieldLoad =
  | 'with the navigation'
  | 'after the navigation'
  | 'fetched, never shown'
  | 'never fetched'
  | 'session lost'

function expectNoEvents(host: ReturnType<typeof fixture>) {
  expect(existsSync(join(host.out, eventsFile))).toBe(false)
  expect(
    host.phases.filter(
      (line) =>
        line.includes('keyboard never appeared') || line.includes(eventsFile),
    ),
  ).toEqual([])
}

/**
 * An Appium session in Mobile Safari whose keyboard is the simulated iPhone, starting on the first page of
 * `cycle`, with the globe moving through the rest. `field` says when the key map page's field comes up, and
 * whether Safari fetched the page at all, which the two pages the field never comes up on tell apart.
 */
function fakeSafari(cycle: Page[], field: FieldLoad = 'with the navigation') {
  const {session, state} = simulator(cycle[0]!, {
    cycle,
    // As on a device: 顔文字 types ^_^ as its first candidate.
    candidates: {顔文字: ['^_^', '^ ^']},
  })
  const deleteSession = vi.fn(() => Promise.resolve())
  // How many more checks of `#field` find nothing: nothing is up before the navigation, and after it as many
  // as `field` says. A check is a look at the page, whether the session waits for the field or taps into it.
  let missing = Infinity
  const onPage = () => {
    if (missing === 0) {
      return true
    }
    missing--
    return false
  }
  /** The timeout of each wait for the field, so a test can say the walk bounded it by thumbjar's budget. */
  const waits: Array<number | undefined> = []
  let html = ''
  const commands: string[] = []
  const url = vi.fn(async (address: string) => {
    if (field !== 'never fetched') {
      html = await (await fetchLocal(address)).text()
    }
    missing =
      field === 'with the navigation'
        ? 0
        : field === 'after the navigation'
          ? 1
          : Infinity
  })
  const keyboardWait = vi.fn((_options: {timeout: number}) =>
    Promise.resolve(true),
  )
  const fallback = vi.fn(() => Promise.resolve())
  const click = vi.fn(() => Promise.resolve())
  const fieldElement = {
    waitForExist: async ({
      timeout,
      timeoutMsg,
    }: {timeout?: number; timeoutMsg?: string} = {}) => {
      waits.push(timeout)
      if (field === 'session lost') {
        throw new Error(
          'Invalid Session ID: A session is either terminated or not started',
        )
      }
      // Polls as WebdriverIO does, a handful of times rather than for the timeout, which no test waits out.
      for (let poll = 0; poll < 5; poll++) {
        if (onPage()) {
          return true
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      // As every WebdriverIO 9 the peer range allows: the timeout's message, and no code before 9.33.
      throw new Error(
        timeoutMsg ??
          `element ("#field") still not existing after ${timeout}ms`,
      )
    },
    isExisting: () => Promise.resolve(onPage()),
    click: () => {
      if (!onPage()) {
        throw new Error(
          'Can\'t call click on element with selector "#field" because element wasn\'t found',
        )
      }
      return click()
    },
  }
  const getOrientation = vi.fn(() => Promise.resolve<unknown>('PORTRAIT'))
  remote.mockResolvedValue({
    getOrientation,
    getContexts: () => Promise.resolve(['NATIVE_APP', 'WEBVIEW_1']),
    switchContext: (context: string) => {
      commands.push(context)
      return Promise.resolve()
    },
    url,
    $: (selector: string) => {
      if (selector === '#field') {
        return fieldElement
      }
      if (selector === '//XCUIElementTypeKeyboard') {
        return {waitForExist: keyboardWait}
      }
      if (
        selector === '(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]'
      ) {
        return {click: fallback}
      }
      return {
        isExisting: () => Promise.resolve(false),
        click: () => Promise.resolve(),
      }
    },
    execute: (script: string, args?: {x: number; y: number}) => {
      commands.push(script)
      return script === 'mobile: source'
        ? session.source()
        : script === 'mobile: tap'
          ? session.tapAt(args!.x, args!.y)
          : script.includes('execCommand')
            ? session.clearField()
            : script.includes('__thumbjarComposition')
              ? Promise.resolve(state.events)
              : session.fieldValue()
    },
    deleteSession,
  })
  async function post(event: {type: string}) {
    const response = await fetchLocal(`${url.mock.calls[0]![0]}events`, {
      method: 'POST',
      body: JSON.stringify(event),
    })
    expect(response.status).toBe(204)
  }
  return {
    state,
    url,
    waits,
    deleteSession,
    getOrientation,
    keyboardWait,
    fallback,
    click,
    post,
    commands,
    get html() {
      return html
    },
  }
}
