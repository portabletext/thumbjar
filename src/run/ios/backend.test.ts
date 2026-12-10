import * as childProcesses from 'node:child_process'
import type {ChildProcess} from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, onTestFinished, test, vi} from 'vitest'
import type {execute} from '../../process.ts'
import type {StageContext} from '../backend.ts'
import {iosBackend} from './backend.ts'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
}))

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

const DEVELOPER = '/Applications/Xcode_16.4.app/Contents/Developer'
const SIMULATOR_APP = `${DEVELOPER}/Applications/Simulator.app`

describe('the iOS prepare stage', () => {
  test('turns the hardware keyboard off, opens the selected Xcode’s Simulator.app on the device, and leaves the Appium that already answers alone', async () => {
    const host = fixture({appiumAnswers: true})
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({status: 0})
    expect({calls: host.calls, started: host.started}).toEqual({
      calls: [
        'plutil -extract AppleKeyboards xml1 -o - .GlobalPreferences.plist',
        'plutil -convert json -o - -',
        'defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false',
        `defaults write com.apple.iphonesimulator DevicePreferences ${UDID} -dict-add`,
        'xcode-select -p',
        `open -a ${SIMULATOR_APP} --args -CurrentDeviceUDID ${UDID}`,
        `pgrep -f ${SIMULATOR_APP}`,
      ],
      started: [],
    })
  })

  test('writes sim.txt with the simulator and the keyboards it came up with', async () => {
    const host = fixture({
      appiumAnswers: true,
      keyboards: [
        'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic',
        'ja_JP-Kana@sw=Kana;hw=Automatic',
        'en_US@sw=QWERTY;hw=Automatic',
      ],
      keyboard: 'ja-JP',
    })
    await iosBackend(WAITS).prepare(host.context)
    expect(readFileSync(join(host.out, 'sim.txt'), 'utf8')).toEqual(
      [
        `udid ${UDID}`,
        'ios 26.2',
        'keyboard ja-JP',
        'wanted ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic ja_JP-Kana@sw=Kana-Japanese;hw=Automatic en_US@sw=QWERTY;hw=Automatic',
        'AppleKeyboards after boot: ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic ja_JP-Kana@sw=Kana;hw=Automatic en_US@sw=QWERTY;hw=Automatic',
        'settled yes',
        '',
      ].join('\n'),
    )
  })

  test('says the keyboards were unreadable rather than leaving sim.txt out, when plutil could not read them', async () => {
    const host = fixture({appiumAnswers: true, keyboards: null})
    await iosBackend(WAITS).prepare(host.context)
    expect(
      readFileSync(join(host.out, 'sim.txt'), 'utf8')
        .split('\n')
        .filter((line) => !line.startsWith('read: '))
        .slice(-3, -1),
    ).toEqual(['AppleKeyboards after boot: unreadable', 'settled no'])
  })

  // Scratch tracing for the iOS ladder's rung 3, not for merge: 2 of 16 fresh runners failed prep on an
  // unreadable AppleKeyboards and the cause was never recorded.
  test('writes why an unreadable read was unreadable: both plutil calls and the plist itself', async () => {
    const host = fixture({appiumAnswers: true, keyboards: null})
    await iosBackend(WAITS).prepare(host.context)
    const traced = readFileSync(join(host.out, 'sim.txt'), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('read: '))
    expect({
      // The extract failed, so there was no subtree to convert and no second call to report.
      extract: traced[0],
      listed: traced[1],
      size: traced[2]?.endsWith('.GlobalPreferences.plist is not there'),
      lines: traced.length,
    }).toEqual({
      extract:
        'read: plutil -extract AppleKeyboards xml1 -o - ' +
        `${host.plist} exited 1: no value at that key path`,
      listed: `read: ls -l exited 1: ls: ${host.plist}: No such file or directory`,
      size: true,
      lines: 3,
    })
  })

  test('writes no read trace when the keyboards came back, so a healthy run leaves sim.txt as it was', async () => {
    const host = fixture({appiumAnswers: true})
    await iosBackend(WAITS).prepare(host.context)
    expect(
      readFileSync(join(host.out, 'sim.txt'), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('read: ')),
    ).toEqual([])
    // And it read the plist without listing it: the trace's own `ls` runs on an unreadable read only.
    expect(host.calls.filter((call) => call.startsWith('ls '))).toEqual([])
  })

  test('fails before it prepares anything when iOS turned multilingual typing on after the boot', async () => {
    const host = fixture({
      appiumAnswers: true,
      keyboards: ['en_US@sw=QWERTY;hw=Automatic;ml=1', 'da_DK@ml=1'],
    })
    const prepared = await iosBackend(WAITS).prepare(host.context)
    const failure =
      'PREP FAILED: iOS turned multilingual typing on. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic;ml=1, da_DK@ml=1], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic]. A test typing on those keyboards would not be typing on the ones this run set up.'
    expect({
      prepared,
      // The stages after the check never ran, so nothing was opened or started on a simulator the run fails on.
      rest: host.calls.filter((call) => !call.startsWith('plutil')),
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

  test('fails when iOS no longer holds a keyboard the run set up, and leaves the emoji one it adds alone', async () => {
    const changed = fixture({
      appiumAnswers: true,
      keyboard: 'ja-JP',
      keyboards: [
        'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic',
        'ja_JP-Kana@sw=Kana;hw=Automatic',
        'en_JP@hw=Automatic;sw=QWERTY',
      ],
    })
    const emoji = fixture({
      appiumAnswers: true,
      keyboards: ['en_US@sw=QWERTY;hw=Automatic', 'emoji@sw=Emoji'],
    })
    expect([
      (await iosBackend(WAITS).prepare(changed.context)).failure,
      (await iosBackend(WAITS).prepare(emoji.context)).failure,
    ]).toEqual([
      'PREP FAILED: the simulator no longer holds en_US@sw=QWERTY;hw=Automatic. AppleKeyboards is [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana;hw=Automatic, en_JP@hw=Automatic;sw=QWERTY], and thumbjar set up [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana-Japanese;hw=Automatic, en_US@sw=QWERTY;hw=Automatic]. A test typing on those keyboards would not be typing on the ones this run set up.',
      undefined,
    ])
  })

  test('starts the Appium thumbjar setup installed when nothing answers, and hands it to the run to stop', async () => {
    const host = fixture({appiumAnswers: false, appiumInstalled: true})
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({status: 0})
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
    expect(await iosBackend(WAITS).prepare(host.context)).toEqual({status: 0})
    expect(host.startedHomes).toEqual([
      join(host.home, '.thumbjar/appium/home'),
    ])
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
    host.verdict([{outcome: 'driver fault'}, {outcome: 'driver fault'}])
    host.appiumLog(NO_SESSION)
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 1)
    expect(host.timing()).toEqual(['PREP NO_SESSION'])
  })

  test('leaves a failed test stage whose Appium opened a session, as one that faulted on the keyboard is', async () => {
    const host = fixture()
    host.verdict([{outcome: 'driver fault', taps: []}])
    host.appiumLog(SESSION)
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 1)
    expect(host.timing()).toEqual([])
  })

  test('leaves a stage whose Appium is the developer’s own, which leaves no log here to read', async () => {
    const host = fixture()
    host.verdict([{outcome: 'driver fault'}])
    await iosBackend(WAITS).diagnostics(host.context, host.context.signal, 1)
    expect(host.timing()).toEqual([])
  })

  test('leaves a failed test stage in which a test typed, and a stage that passed', async () => {
    const typed = fixture()
    typed.verdict([{outcome: 'failed', taps: [{keys: 3, events: 3}]}])
    typed.appiumLog(NO_SESSION)
    await iosBackend(WAITS).diagnostics(typed.context, typed.context.signal, 1)
    const passed = fixture()
    passed.verdict([{outcome: 'driver fault'}])
    passed.appiumLog(NO_SESSION)
    await iosBackend(WAITS).diagnostics(
      passed.context,
      passed.context.signal,
      0,
    )
    expect([typed.timing(), passed.timing()]).toEqual([[], []])
  })
})

type Fixture = {
  keyboard?: string
  /**
   * What the simulator's `AppleKeyboards` holds, the English keyboard unless given. `null` is a plutil that
   * cannot read it, as it cannot on a device whose plist has no such key.
   */
  keyboards?: string[] | null
  appiumAnswers?: boolean
  appiumInstalled?: boolean
  /** Whether the installed Appium can be run at all: `false` makes it a file with no execute bit. */
  appiumRuns?: boolean
  simulatorApp?: boolean
  booted?: boolean
  listStatus?: number
  screenshotStatus?: number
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
  vi.stubEnv('HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  // The server answers only when the fixture says it does, so no test reaches a real port 4723. One the stage
  // started answers from then on, as a real Appium does once it is listening.
  let answering = given.appiumAnswers === true
  vi.stubGlobal('fetch', () =>
    answering
      ? Promise.resolve(new Response('{}', {status: 200}))
      : Promise.reject(new Error('ECONNREFUSED')),
  )
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const calls: string[] = []
  const started: string[] = []
  const startedHomes: (string | undefined)[] = []
  const kept: ChildProcess[] = []
  const phases: string[] = []
  // An Appium that never runs: the test only reads how it was started and that the run was handed it to stop.
  const realSpawn = childProcesses.spawn
  vi.spyOn(childProcesses, 'spawn').mockImplementation(((
    command: string,
    args: readonly string[],
    options?: {env?: NodeJS.ProcessEnv},
  ) => {
    started.push([command, ...args].join(' '))
    startedHomes.push(options?.env?.APPIUM_HOME)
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
          ? `plutil ${action} ${key} xml1 -o - ${args.at(-1)!.split('/').at(-1)}`
          : shown,
      )
      if (action === '-extract') {
        const keyboards = given.keyboards ?? ['en_US@sw=QWERTY;hw=Automatic']
        return Promise.resolve(
          given.keyboards === null
            ? {status: 1, stdout: '', stderr: 'no value at that key path'}
            : {status: 0, stdout: JSON.stringify(keyboards), stderr: ''},
        )
      }
      // The convert hands back what the extract wrote, as plutil does for a subtree that holds no <data>.
      return Promise.resolve({
        status: 0,
        stdout: typeof options.stdin === 'object' ? options.stdin.text : '',
        stderr: '',
      })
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
    if (tool === 'ls') {
      // Scratch tracing for rung 3. No fixture creates the plist, so `ls` answers as it does for a file
      // that is not there, word for word as macOS 15's does.
      return Promise.resolve({
        status: 1,
        stdout: '',
        stderr: `ls: ${args.at(-1)!}: No such file or directory`,
      })
    }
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
    if (args[1] === 'list') {
      return Promise.resolve(
        given.listStatus === undefined
          ? {status: 0, stdout: JSON.stringify(listed), stderr: ''}
          : {status: given.listStatus, stdout: '', stderr: ''},
      )
    }
    if (args[1] === 'io') {
      return Promise.resolve({
        status: given.screenshotStatus ?? 0,
        stdout: '',
        stderr: '',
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
    /** The plist the keyboard read goes to, which no fixture creates: the trace reports it as absent. */
    plist: join(
      home,
      'Library/Developer/CoreSimulator/Devices',
      UDID,
      'data/Library/Preferences/.GlobalPreferences.plist',
    ),
    calls,
    started,
    startedHomes,
    home,
    kept,
    phases,
    context,
    timing: () =>
      existsSync(join(out, 'timing.txt'))
        ? readFileSync(join(out, 'timing.txt'), 'utf8')
            .trimEnd()
            .split('\n')
            .map((line) => line.replace(/ at \d+$/, ''))
        : [],
    verdict: (tests: unknown[]) =>
      writeFileSync(
        join(out, 'verdict.json'),
        JSON.stringify({version: 1, thumbjar: '1.2.1', tests}),
      ),
    /** The log an Appium this run started leaves; a run that starts none leaves the file absent. */
    appiumLog: (text: string) => writeFileSync(join(out, 'appium.log'), text),
  }
}
