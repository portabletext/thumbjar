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
import {writeKeyMap} from '../key-map.ts'
import {CALLS_FILE, TESTS_FILE} from '../records.ts'
import {writeSession} from '../session.ts'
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
        'No Android device to type on (adb get-state timed out after 0.5s). Start your command with `thumbjar run --device android --keyboard en-US --page editor.html -- <command>`, which boots and prepares the emulator, see the thumbjar README.',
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
      settled: `No Android device to type on (adb get-state (pid ${shell}) still runs after SIGKILL). Start your command with \`thumbjar run --device android --keyboard en-US --page editor.html -- <command>\`, which boots and prepares the emulator, see the thumbjar README.`,
      inBound: true,
    })
  }, 10_000)

  test("removes the verdict and the records an earlier run left in the project's out directory", async () => {
    const root = directory
    const out = join(root, 'out')
    mkdirSync(out)
    // The records are appended to, so an earlier run's lines would be read as this run's calls and tests.
    const left = ['verdict.json', 'calls.jsonl', 'tests.jsonl']
    for (const name of left) {
      writeFileSync(join(out, name), '{}')
    }
    // A file of this run's that is not a record, which stays.
    writeFileSync(join(out, 'phases.log'), '')
    vi.stubEnv('PATH', root)

    await expect(
      globalSetup({
        globalConfig: {root},
        getProvidedContext: () => ({thumbjar}),
      }),
    ).rejects.toThrow('adb is not on PATH')
    expect({
      removed: left.map((name) => existsSync(join(out, name))),
      kept: existsSync(join(out, 'phases.log')),
    }).toEqual({removed: [false, false, false], kept: true})
  })

  test("keeps the records of the run's own attempt, which `thumbjar run` emptied for", async () => {
    const out = join(directory, 'elsewhere', 'out')
    mkdirSync(out, {recursive: true})
    // What an earlier Vitest invocation of the same command, or an `openJar` call before it, left.
    const kept = ['verdict.json', CALLS_FILE, TESTS_FILE]
    for (const name of kept) {
      writeFileSync(join(out, name), '{}\n')
    }
    const sessionFile = join(directory, 'thumbjar-session.json')
    writeSession(sessionFile, {
      device: 'android',
      keyboard: 'en-US',
      pageUrl: 'http://localhost:8765/editor.html',
      out,
      keyMapFile: join(out, 'thumbjar-keys.json'),
    })
    vi.stubEnv('THUMBJAR_SESSION', sessionFile)
    vi.stubEnv('PATH', directory)
    const provided: Record<string, unknown> = {}

    await expect(
      globalSetup({
        // The Vitest root, which the session's out is not under.
        globalConfig: {root: directory},
        getProvidedContext: () => ({thumbjar}),
        provide: (key, value) => {
          provided[key] = value
        },
      }),
    ).rejects.toThrow('adb is not on PATH')
    expect({
      provided,
      left: kept.map((name) => readFileSync(join(out, name), 'utf8')),
      rootOut: existsSync(join(directory, 'out')),
    }).toEqual({
      provided: {thumbjarOutDir: out},
      left: ['{}\n', '{}\n', '{}\n'],
      rootOut: false,
    })
  })

  test('provides the out directory under the Vitest root without a session, as a plain `vitest run` has none', async () => {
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
    // The key map goes to the calls through the session `thumbjar run` writes, not the provided context.
    expect(provide.mock.calls).toEqual([['thumbjarOutDir', out]])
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
      'No Android device to type on (adb is not on PATH). Start your command with `thumbjar run --device android --keyboard en-US --page editor.html -- <command>`, which boots and prepares the emulator, see the thumbjar README.',
    )
  })

  test('throws when thumbjar metadata is missing', async () => {
    await expect(globalSetup({getProvidedContext: () => ({})})).rejects.toThrow(
      'The global setup needs `thumbjar` in the provided context; define the project with `jarProject`.',
    )
  })

  test('provides the iOS map a run prepared, from the same file as on Android', async () => {
    const root = directory
    const out = join(root, 'out')
    const map = {
      keyboard: 'ja-JP',
      layout: 'romaji',
      pages: [{id: 'letters', name: 'romaji letters', keys: []}],
    }
    writeKeyMap(join(out, 'thumbjar-keys.json'), map)
    resolvePeer.mockReturnValue('/webdriverio/index.js')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: true, status: 200}))
    const provide = vi.fn()

    await globalSetup({
      globalConfig: {root},
      getProvidedContext: () => ({
        thumbjar: {...thumbjar, device: 'ios', keyboard: 'ja-JP'},
      }),
      provide,
    })

    expect(provide.mock.calls).toEqual([['thumbjarOutDir', out]])
    // The keyboard is walked by `thumbjar run`'s preparation, never here.
    expect(remote.mock.calls).toEqual([])
  })

  test('provides no iOS map, rather than walking one, when no run prepared one', async () => {
    const root = directory
    resolvePeer.mockReturnValue('/webdriverio/index.js')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: true, status: 200}))
    const provide = vi.fn()

    await globalSetup({
      globalConfig: {root},
      getProvidedContext: () => ({
        thumbjar: {...thumbjar, device: 'ios', keyboard: 'ja-JP'},
      }),
      provide,
    })

    expect(provide.mock.calls).toEqual([['thumbjarOutDir', join(root, 'out')]])
    expect(remote.mock.calls).toEqual([])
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

function setup(): Promise<void> {
  return globalSetup({
    getProvidedContext: () => ({thumbjar}),
  })
}

function fakeAdb(script: string): void {
  writeFileSync(join(directory, 'adb'), script)
  chmodSync(join(directory, 'adb'), 0o755)
}
