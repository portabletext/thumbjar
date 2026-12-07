import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {GLOBAL_SETUP_ADB_SECONDS, JOIN_GRACE_SECONDS} from '../device/budget.ts'
import {sleep} from '../device/util.ts'
import {typeIosText, type IosTypingSession} from '../ios/key-map.ts'
import {iosKeyMapDirectory} from '../ios/keys.ts'
import {simulator, xml, type Page} from '../ios/simulator.test-support.ts'
import {
  invalidateKeyMap,
  KeyUnavailableError,
  readKeyMap,
  StaleKeyMapError,
  writeKeyMap,
  type KeyMap,
} from '../key-map.ts'
import globalSetup from './global-setup.ts'

// Half a second instead of 30. The typed `vi.mock(import(...))` form rejects it, as the export's type
// is the literal 30.
vi.mock('../device/budget.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  GLOBAL_SETUP_ADB_SECONDS: 0.5,
}))

vi.mock('../device/util.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../device/util.ts')>()),
  sleep: vi.fn(),
}))

const {resolvePeer, remote} = vi.hoisted(() => ({
  resolvePeer: vi.fn(),
  remote: vi.fn(),
}))
vi.mock('webdriverio', () => ({remote}))
vi.mock('node:module', () => ({
  createRequire: () => ({resolve: resolvePeer}),
}))

let directory: string
const leftRunning: number[] = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'thumbjar-global-setup-'))
  vi.stubEnv('PATH', `${directory}:${process.env.PATH}`)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resolvePeer.mockReset()
  remote.mockReset()
  vi.mocked(sleep).mockClear()
  for (const pid of leftRunning.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  rmSync(directory, {recursive: true, force: true})
})

const thumbjar = {
  version: 2 as const,
  device: 'android' as const,
  keyboard: 'en-US' as const,
  page: 'editor.html',
}

describe('the global setup', () => {
  test('names the iOS prerequisites when webdriverio is missing', async () => {
    resolvePeer.mockImplementation(() => {
      throw new Error('module missing')
    })
    await expect(
      globalSetup({
        getProvidedContext: () => ({
          thumbjar: {...thumbjar, device: 'ios'},
        }),
      }),
    ).rejects.toThrow(
      'iOS needs the optional `webdriverio` peer dependency and an Appium XCUITest server on port 4723, see the thumbjar README.',
    )
  })

  test('names the iOS prerequisites when Appium is unavailable', async () => {
    resolvePeer.mockReturnValue('/webdriverio/index.js')
    const request = vi.fn().mockRejectedValue(new Error('connection refused'))
    vi.stubGlobal('fetch', request)
    await expect(
      globalSetup({
        getProvidedContext: () => ({
          thumbjar: {...thumbjar, device: 'ios'},
        }),
      }),
    ).rejects.toThrow(
      'iOS needs the optional `webdriverio` peer dependency and an Appium XCUITest server on port 4723, see the thumbjar README.',
    )
    expect(request.mock.calls[0]?.[0]).toEqual('http://127.0.0.1:4723/status')
  })

  test('fails within its bound when adb ignores SIGTERM', async () => {
    fakeAdb(
      `#!${process.execPath}\nprocess.on('SIGTERM', () => {}); setInterval(() => {}, 1000)`,
    )
    const start = Date.now()

    const settled = await setup().catch((error: Error) => error.message)

    expect({
      settled,
      inBound:
        Date.now() - start <
        (GLOBAL_SETUP_ADB_SECONDS + JOIN_GRACE_SECONDS) * 1000,
    }).toEqual({
      settled:
        'No Android device to type on (adb get-state timed out after 0.5s). Run the test file with `thumbjar run <file>`, which boots and prepares the emulator, see the thumbjar README.',
      inBound: true,
    })
  }, 10_000)

  test('fails within its bound when adb outlives SIGKILL', async () => {
    // The shell ignores SIGTERM and its background sleep keeps adb's output open after SIGKILL.
    const pids = join(directory, 'pids')
    fakeAdb(
      `#!/bin/sh\ntrap '' TERM\nsleep 60 &\necho "$$ $!" > ${JSON.stringify(pids)}\nwait`,
    )
    const start = Date.now()

    const settled = await setup().catch((error: Error) => error.message)
    const [shell, sleep] = readFileSync(pids, 'utf8')
      .trim()
      .split(' ')
      .map(Number)
    leftRunning.push(sleep!)

    expect({
      settled,
      inBound:
        Date.now() - start <
        (GLOBAL_SETUP_ADB_SECONDS + JOIN_GRACE_SECONDS) * 1000,
    }).toEqual({
      settled: `No Android device to type on (adb get-state (pid ${shell}) still runs after SIGKILL). Run the test file with \`thumbjar run <file>\`, which boots and prepares the emulator, see the thumbjar README.`,
      inBound: true,
    })
  }, 10_000)

  test("removes the verdict an earlier run left in the project's out directory", async () => {
    const root = directory
    const out = join(root, 'out')
    mkdirSync(out)
    writeFileSync(join(out, 'verdict.json'), '{}')
    vi.stubEnv('PATH', root)

    await expect(
      globalSetup({
        globalConfig: {root},
        getProvidedContext: () => ({thumbjar}),
      }),
    ).rejects.toThrow('adb is not on PATH')
    expect(existsSync(join(out, 'verdict.json'))).toEqual(false)
  })

  test('provides the out directory under the Vitest root, whatever the working directory', async () => {
    const root = directory
    vi.stubEnv('PATH', root)
    const provided: Record<string, unknown> = {}

    await expect(
      globalSetup({
        globalConfig: {root},
        getProvidedContext: () => ({thumbjar}),
        provide: (key, value) => {
          provided[key] = value
        },
      }),
    ).rejects.toThrow('adb is not on PATH')
    expect(provided).toEqual({thumbjarOutDir: join(root, 'out')})
  })

  test('provides the keyboard map prepared in the Vitest output directory', async () => {
    const root = directory
    const out = join(root, 'out')
    const map = {
      keyboard: 'en-US',
      layout: 'qwerty',
      pages: [{id: 'letters', name: 'letters', keys: []}],
    }
    writeKeyMap(join(out, 'thumbjar-keys.json'), map)
    fakeAdb('#!/bin/sh\nprintf "device\\n"')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({status: 200}))
    const provide = vi.fn()
    await globalSetup({
      globalConfig: {root},
      getProvidedContext: () => ({thumbjar}),
      provide,
    })
    expect(provide.mock.calls).toEqual([
      ['thumbjarOutDir', out],
      ['thumbjarKeys', map],
    ])
  })

  test('keeps out under the Vitest root when the project has its own root', async () => {
    const root = directory
    const out = join(root, 'out')
    mkdirSync(out)
    writeFileSync(join(out, 'verdict.json'), '{}')
    vi.stubEnv('PATH', root)
    const provided: Record<string, unknown> = {}
    const project = {
      config: {root: join(root, 'packages', 'editor')},
      globalConfig: {root},
      getProvidedContext: () => ({thumbjar}),
      provide: (key: string, value: unknown) => {
        provided[key] = value
      },
    }

    await expect(globalSetup(project)).rejects.toThrow('adb is not on PATH')
    expect({
      provided,
      verdictLeft: existsSync(join(out, 'verdict.json')),
    }).toEqual({provided: {thumbjarOutDir: out}, verdictLeft: false})
  })

  test('warns and goes on when the verdict cannot be removed', async () => {
    const root = directory
    const out = join(root, 'out')
    mkdirSync(join(out, 'verdict.json'), {recursive: true})
    vi.stubEnv('PATH', root)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      await expect(
        globalSetup({
          globalConfig: {root},
          getProvidedContext: () => ({thumbjar}),
        }),
      ).rejects.toThrow('adb is not on PATH')
      expect(warn.mock.calls).toEqual([
        [
          `${join(out, 'verdict.json')} from an earlier run not removed: SystemError [ERR_FS_EISDIR]: Path is a directory: rm returned EISDIR (is a directory) ${join(out, 'verdict.json')}`,
        ],
      ])
    } finally {
      warn.mockRestore()
    }
  })

  test('names a missing adb', async () => {
    vi.stubEnv('PATH', directory)

    await expect(setup()).rejects.toThrow(
      'No Android device to type on (adb is not on PATH). Run the test file with `thumbjar run <file>`, which boots and prepares the emulator, see the thumbjar README.',
    )
  })

  test('throws when thumbjar metadata is missing', async () => {
    await expect(globalSetup({getProvidedContext: () => ({})})).rejects.toThrow(
      'The global setup needs `thumbjar` in the provided context; define the project with `jarProject`.',
    )
  })

  test('checks the page at the port THUMBJAR_PAGE_PORT names', async () => {
    vi.stubEnv('THUMBJAR_PAGE_PORT', '9000')
    const request = vi.fn().mockResolvedValue({ok: true, status: 200})
    vi.stubGlobal('fetch', request)
    fakeAdb(`#!/bin/sh\necho device`)
    await setup()
    expect(request.mock.calls[0]?.[0]).toEqual(
      'http://localhost:9000/editor.html',
    )
  })
})

describe('the iOS key map', () => {
  const cacheFile = (runtime: string) =>
    join(
      directory,
      'home',
      '.thumbjar',
      `${runtime}.thumbjar-keys-v2-ja-JP-romaji.json`,
    )
  const preferences = () =>
    join(
      directory,
      'home',
      'Library',
      'Developer',
      'CoreSimulator',
      'Devices',
      'SIM-1',
      'data',
      'Library',
      'Preferences',
      '.GlobalPreferences.plist',
    )

  beforeEach(() => {
    vi.stubEnv('HOME', join(directory, 'home'))
    vi.stubEnv('THUMBJAR_IOS_UDID', 'SIM-1')
    resolvePeer.mockReturnValue('/webdriverio/index.js')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: true, status: 200}))
    // The simulator's runtime from its device.plist and its two keyboards from its global preferences. The
    // conversion passes its input through, so the extracted keyboards are already JSON.
    fakePlutil(
      `if [ "$1" = -convert ]; then cat; exit 0; fi\ncase "$2" in\n  runtime) echo com.apple.CoreSimulator.SimRuntime.iOS-18-3 ;;\n  AppleKeyboards) echo '["ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic","en_US@sw=QWERTY;hw=Automatic"]' ;;\n  *) exit 1 ;;\nesac`,
    )
  })

  function iosSetup() {
    const provide = vi.fn()
    return {
      provide,
      settled: globalSetup({
        globalConfig: {root: directory},
        getProvidedContext: () => ({
          thumbjar: {...thumbjar, device: 'ios', keyboard: 'ja-JP'},
        }),
        provide,
      }),
    }
  }

  test('walks the keyboard in Safari on a cache miss, caches the map and provides it', async () => {
    const safari = fakeSafari('english-letters', [
      'english-letters',
      'romaji-letters',
    ])
    const {provide, settled} = iosSetup()
    await settled

    const provided = provide.mock.calls.find(
      ([key]) => key === 'thumbjarKeys',
    )?.[1]
    expect({
      keyboard: provided.keyboard,
      layout: provided.layout,
      cacheFile: provided.cacheFile,
      pages: provided.pages.map(({name}: {name: string}) => name).sort(),
    }).toEqual({
      keyboard: 'ja-JP',
      layout: 'romaji',
      cacheFile: cacheFile('iOS-18-3'),
      pages: [
        'romaji letters',
        'romaji numbers',
        'romaji symbols',
        'romaji uppercase',
      ],
    })
    expect(readKeyMap(join(directory, 'out', 'thumbjar-keys.json'))).toEqual(
      provided,
    )
    const {cacheFile: _cacheFile, ...cached} = provided
    expect(readKeyMap(cacheFile('iOS-18-3'))).toEqual(cached)
    // The globe went from English to Romaji before the walk, which ends on the letters with the field empty.
    expect(safari.state.taps[0]).toEqual('globe')
    expect([safari.state.page, safari.state.text]).toEqual([
      'romaji-letters',
      '',
    ])
    expect(safari.url.mock.calls[0]?.[0]).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/$/,
    )
    expect(safari.deleteSession.mock.calls.length).toEqual(1)
  })

  test('provides the cached map without opening a session', async () => {
    const map = {
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    }
    writeKeyMap(cacheFile('iOS-18-3'), map)
    const {provide, settled} = iosSetup()
    await settled

    const provided = {...map, cacheFile: cacheFile('iOS-18-3')}
    expect(provide.mock.calls).toEqual([
      ['thumbjarOutDir', join(directory, 'out')],
      ['thumbjarKeys', provided],
    ])
    expect(readKeyMap(join(directory, 'out', 'thumbjar-keys.json'))).toEqual(
      provided,
    )
    expect(remote.mock.calls).toEqual([])
  })

  test('walks again when the cached map is for another simulator runtime', async () => {
    writeKeyMap(cacheFile('iOS-17-5'), {
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    })
    fakeSafari('romaji-letters', ['romaji-letters'])
    const {provide, settled} = iosSetup()
    await settled

    const provided = provide.mock.calls.find(
      ([key]) => key === 'thumbjarKeys',
    )?.[1]
    expect(provided.cacheFile).toEqual(cacheFile('iOS-18-3'))
    expect(provided.pages.length).toEqual(4)
    expect(remote.mock.calls.length).toEqual(1)
  })

  test('walks again over a map cached before the space key left the page identity', async () => {
    // A map cached before then holds iOS's space key on every page, so its pages never match the keyboard on screen.
    const old = join(
      directory,
      'home',
      '.thumbjar',
      'iOS-18-3.thumbjar-keys-v1-ja-JP-romaji.json',
    )
    writeKeyMap(old, {
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    })
    fakeSafari('romaji-letters', ['romaji-letters'])
    const {provide, settled} = iosSetup()
    await settled

    const provided = provide.mock.calls.find(
      ([key]) => key === 'thumbjarKeys',
    )?.[1]
    expect(provided.cacheFile).not.toEqual(old)
    expect(provided.pages.length).toEqual(4)
    expect(remote.mock.calls.length).toEqual(1)
  })

  /** The map a first setup walks and caches, and `type` typing `text` through it, as a `type` step does. */
  async function typeThroughCachedMap(
    live: IosTypingSession,
    text: string,
  ): Promise<{map: KeyMap; error: unknown}> {
    fakeSafari('romaji-letters', ['romaji-letters'])
    const first = iosSetup()
    await first.settled
    const map = first.provide.mock.calls.find(
      ([key]) => key === 'thumbjarKeys',
    )?.[1] as KeyMap
    expect(existsSync(map.cacheFile!)).toBe(true)
    const error = await typeIosText(
      live,
      map,
      text,
      () => {},
      () => {
        invalidateKeyMap(map.cacheFile, iosKeyMapDirectory())
      },
    ).catch((error: unknown) => error)
    return {map, error}
  }

  /** A keyboard on `start` whose taps go through `tapAt`, with the field's text as its input. */
  function liveKeyboard(
    start: string,
    extra: Record<string, string>,
    tapAt?: IosTypingSession['tapAt'],
  ): IosTypingSession {
    const {session} = simulator(start, {extra})
    return {
      source: () => session.source(),
      tapAt: tapAt ?? ((x, y) => session.tapAt(x, y)),
      input: async () => ({text: await session.fieldValue(), events: []}),
      composing: () => session.composing(),
    }
  }

  async function walksAgain(): Promise<void> {
    remote.mockClear()
    fakeSafari('romaji-letters', ['romaji-letters'])
    const {provide, settled} = iosSetup()
    await settled
    expect(remote.mock.calls.length).toEqual(1)
    expect(
      provide.mock.calls.find(([key]) => key === 'thumbjarKeys')?.[1].pages
        .length,
    ).toEqual(4)
  }

  test('removes the cached map and walks again when the keyboard on screen is not a page of the map', async () => {
    const {map, error} = await typeThroughCachedMap(
      liveKeyboard('changed', {
        changed: xml['romaji-letters'].replaceAll('"q"', '"ä"'),
      }),
      'q',
    )
    expect(error).toBeInstanceOf(StaleKeyMapError)
    expect((error as Error).message).not.toContain('Gboard')
    expect(existsSync(map.cacheFile!)).toBe(false)
    await walksAgain()
  })

  test('removes the cached map and walks again when a key the map says types something types nothing', async () => {
    const {map, error} = await typeThroughCachedMap(
      liveKeyboard('romaji-letters', {}, () => Promise.resolve()),
      'q',
    )
    expect(error).toBeInstanceOf(StaleKeyMapError)
    expect((error as Error).message).not.toContain('Gboard')
    expect(existsSync(map.cacheFile!)).toBe(false)
    await walksAgain()
  })

  test('keeps the cached map when it has no key for a character and fits the keyboard on screen', async () => {
    const {map, error} = await typeThroughCachedMap(
      liveKeyboard('romaji-letters', {}),
      '😀',
    )
    expect(error).toBeInstanceOf(KeyUnavailableError)
    expect(error).not.toBeInstanceOf(StaleKeyMapError)
    expect(existsSync(map.cacheFile!)).toBe(true)
  })

  test('counts the enabled keyboards when the preferences also hold data values', async () => {
    // Real plutil refuses `-extract <key> json` on the whole file once it holds any <data> value, which iOS writes
    // into the global preferences after boot. The key's own XML still extracts, and converts on its own.
    fakePlutil(
      [
        'if [ "$1" = -convert ]; then cat > /dev/null; echo \'["ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic","en_US@sw=QWERTY;hw=Automatic"]\'; exit 0; fi',
        'case "$2:$3" in',
        '  runtime:raw) echo com.apple.CoreSimulator.SimRuntime.iOS-18-3 ;;',
        '  AppleKeyboards:json) echo "invalid object in plist for destination format" >&2; exit 1 ;;',
        '  AppleKeyboards:xml1) echo "<plist><array><string>ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic</string><string>en_US@sw=QWERTY;hw=Automatic</string></array></plist>" ;;',
        '  *) exit 1 ;;',
        'esac',
      ].join('\n'),
    )
    fakeSafari('english-letters', ['english-letters', 'romaji-letters'])
    const {provide, settled} = iosSetup()
    await settled
    expect(
      provide.mock.calls.find(([key]) => key === 'thumbjarKeys')?.[1].layout,
    ).toBe('romaji')
  })

  test("names the simulator's preferences file when it cannot count the enabled keyboards", async () => {
    fakePlutil(
      'case "$2" in\n  runtime) echo com.apple.CoreSimulator.SimRuntime.iOS-18-3 ;;\n  *) echo "file does not exist" >&2; exit 1 ;;\nesac',
    )
    await expect(iosSetup().settled).rejects.toThrow(
      `Could not read AppleKeyboards from ${preferences()}`,
    )
    expect(remote.mock.calls).toEqual([])
  })
})

/**
 * An Appium session in Mobile Safari whose keyboard is the simulated iPhone, starting on `start`, with the globe
 * moving through `cycle`.
 */
function fakeSafari(start: Page, cycle: Page[]) {
  const {session, state} = simulator(start, {
    cycle,
    // As on a device: 顔文字 types ^_^ as its first candidate.
    candidates: {顔文字: ['^_^', '^ ^']},
  })
  const url = vi.fn()
  const deleteSession = vi.fn(() => Promise.resolve())
  remote.mockResolvedValue({
    getContexts: () => Promise.resolve(['NATIVE_APP', 'WEBVIEW_1']),
    switchContext: () => Promise.resolve(),
    url,
    $: () => ({
      waitForExist: () => Promise.resolve(true),
      isExisting: () => Promise.resolve(false),
      click: () => Promise.resolve(),
    }),
    execute: (script: string, args?: {x: number; y: number}) =>
      script === 'mobile: source'
        ? session.source()
        : script === 'mobile: tap'
          ? session.tapAt(args!.x, args!.y)
          : script.includes('execCommand')
            ? session.clearField()
            : script.includes('__thumbjarComposition')
              ? Promise.resolve(state.events)
              : session.fieldValue(),
    deleteSession,
  })
  return {state, url, deleteSession}
}

function fakePlutil(body: string): void {
  writeFileSync(join(directory, 'plutil'), `#!/bin/sh\n${body}\n`)
  chmodSync(join(directory, 'plutil'), 0o755)
}

function setup(): Promise<void> {
  return globalSetup({
    getProvidedContext: () => ({thumbjar}),
  })
}

function fakeAdb(script: string): void {
  writeFileSync(join(directory, 'adb'), script)
  chmodSync(join(directory, 'adb'), 0o755)
}
