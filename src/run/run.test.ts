import * as childProcesses from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {createRequire, Module} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname, join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, onTestFinished, test, vi} from 'vitest'
import {
  deviceTestFileSeconds,
  RUN_TEST_KILL_SECONDS,
  COMMAND_READ_SECONDS,
  COMMAND_KILL_SECONDS,
  DIAGNOSTICS_SECONDS,
  KILL_GRACE_SECONDS,
} from '../device/budget.ts'
import {processAlive} from '../process.test-support.ts'
import * as processes from '../process.ts'
import {run} from './run.ts'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
}))

// Taken before any test spies on it, so a spy a timed-out test left behind is never taken for it.
const realSpawn = childProcesses.spawn

// Every run starts the page URL read, a Node process that loads Vitest and the config, which takes seconds under
// the full suite's load.
vi.setConfig({testTimeout: 30_000})

let lastRunExit: number | null = null
// The PREP FAILED line `thumbjar prepare` logs for a real CI boot whose Gboard never loaded the dictionary.
const NEVER_LOADED =
  "Gboard's Japanese dictionary never loaded on this boot: Gboard 15.1.08.726012951-preload-x86_64 logged no `data_loader.cc` `New data is loaded` line for a `mozcdata-<version>.data` file within 360s of boot. It logged `Fallback to minimal engine`, and 2 downloads of `__MOZCPACK_mozcmain_ja_JP` were cancelled. The capture may also lack the line: the main buffer had dropped 2865 of its 9812 lines by the capture's first dump, so the capture may lack lines from boot on, its oldest kept line is from 26.9s after boot, so a load before then would not show. See ja-dictionary.log for the dictionary lines it saw."

const orphanTestCap = 1
const orphanRecorderBound =
  orphanTestCap +
  RUN_TEST_KILL_SECONDS +
  COMMAND_READ_SECONDS +
  COMMAND_KILL_SECONDS +
  DIAGNOSTICS_SECONDS +
  COMMAND_KILL_SECONDS +
  COMMAND_KILL_SECONDS

// How long the run gets to start every stage, the page URL read's load of Vitest and the config included.
const orphanStartSeconds = 15

const orphanTestTimeout =
  (orphanStartSeconds + orphanRecorderBound + 1 + 10) * 1000

test(
  'bounds every stage after the run process group is killed',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'thumbjar-orphan-'))
    const pids = join(directory, 'pids')
    const cap = orphanTestCap
    const logcatBound = orphanRecorderBound
    try {
      const bin = join(directory, 'bin')
      mkdirSync(bin)
      const stage = `import {appendFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
const kind=process.argv[2]
appendFileSync(${JSON.stringify(pids)},kind+' '+process.pid+'\\n')
if(kind==='prepare') process.exit(0)
if(kind==='vitest') spawn(process.execPath,[${JSON.stringify(join(directory, 'stage.mjs'))},'descendant'],{stdio:'ignore'})
if(kind==='serve')createServer().listen(0,'127.0.0.1')
if(kind!=='serve') process.on('SIGTERM',()=>{})
setInterval(()=>{},1000)
`
      const stageFile = join(directory, 'stage.mjs')
      writeFileSync(stageFile, stage)
      const loader = join(directory, 'loader.mjs')
      writeFileSync(
        loader,
        `import {registerHooks} from 'node:module'
registerHooks({load(url,context,next){if(url.endsWith('/bin.ts') && ['serve','prepare'].includes(process.argv[2]))return {format:'module',shortCircuit:true,source:${JSON.stringify(`await import(${JSON.stringify(stageFile)})`)}};if(url.endsWith('/run/cap.ts'))return {format:'module',shortCircuit:true,source:'process.stdout.write("${cap}")'};return next(url,context)}})
`,
      )
      const vitest = join(directory, 'node_modules/vitest')
      mkdirSync(vitest, {recursive: true})
      writeFileSync(
        join(vitest, 'package.json'),
        JSON.stringify({exports: {'./node': './vitest.mjs'}}),
      )
      writeFileSync(
        join(vitest, 'vitest.mjs'),
        `process.argv[2]='vitest';await import(${JSON.stringify(stageFile)});await new Promise(()=>{})`,
      )
      writeFileSync(
        join(bin, 'adb'),
        `#!${process.execPath}
const fs=require('node:fs')
if(process.argv.slice(2).join(' ')==='logcat -v time') {fs.appendFileSync(${JSON.stringify(pids)},'logcat '+process.pid+' '+process.ppid+'\\n');setInterval(()=>{},1000)}
`,
      )
      chmodSync(join(bin, 'adb'), 0o755)
      writeFileSync(
        join(directory, 'vitest.config.mjs'),
        `export default {test:{projects:[${deviceProject('en', 'foo.test.ts', {page: 'index.html'})}]}}\n`,
      )
      writeFileSync(join(directory, 'foo.test.ts'), '')
      writeFileSync(join(directory, 'index.html'), '')
      const bootstrap = join(directory, 'run.mjs')
      writeFileSync(
        bootstrap,
        `process.argv=[process.argv[0],${JSON.stringify(fileURLToPath(new URL('../bin.ts', import.meta.url)))},'run','foo.test.ts','--config','vitest.config.mjs'];await import(${JSON.stringify(fileURLToPath(new URL('../bin.ts', import.meta.url)))})
`,
      )
      const child = childProcesses.spawn(
        process.execPath,
        ['--import', loader, bootstrap],
        {
          cwd: directory,
          detached: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            NODE_PATH: '',
            THUMBJAR_KEYBOARD: undefined,
            THUMBJAR_OUT_DIR: undefined,
            THUMBJAR_PAGE_URL: undefined,
            THUMBJAR_PAGE_PORT: undefined,
            THUMBJAR_BOOTED: undefined,
            NODE_OPTIONS: `--import=${loader}`,
          },
        },
      )
      await vi.waitFor(
        () => {
          const started = readFileSync(pids, 'utf8')
            .trim()
            .split('\n')
            .map((line) => line.split(' ')[0])
          expect(
            ['serve', 'vitest', 'descendant', 'logcat'].every((name) =>
              started.includes(name),
            ),
          ).toEqual(true)
        },
        {timeout: orphanStartSeconds * 1000},
      )
      const killedAt = Date.now()
      const remaining = (seconds: number) =>
        Math.max(1, killedAt + seconds * 1000 + 1000 - Date.now())
      process.kill(-child.pid!, 'SIGKILL')
      const started = readFileSync(pids, 'utf8')
        .trim()
        .split('\n')
        .map((line) => line.split(' '))
      const serve = started.find(([name]) => name === 'serve')!
      await vi.waitFor(
        () => expect(processAlive(Number(serve[1]))).toEqual(false),
        {timeout: remaining(RUN_TEST_KILL_SECONDS)},
      )
      const stagePids = started
        .filter(
          ([name]) =>
            name === 'vitest' || name === 'descendant' || name === 'serve',
        )
        .map(([, pid]) => Number(pid))
      await vi.waitFor(
        () => expect(stagePids.filter((pid) => processAlive(pid))).toEqual([]),
        {timeout: remaining(cap + RUN_TEST_KILL_SECONDS)},
      )
      const recorder = started.find(([name]) => name === 'logcat')!
      expect(processAlive(Number(recorder[2]))).toEqual(true)
      expect(
        readFileSync(`/proc/${recorder[2]}/cmdline`, 'utf8').includes(
          '/run/logcat.ts',
        ),
      ).toEqual(true)
      await vi.waitFor(
        () => expect(processAlive(Number(recorder[1]))).toEqual(false),
        {timeout: remaining(logcatBound)},
      )
    } finally {
      if (existsSync(pids)) {
        for (const line of readFileSync(pids, 'utf8').trim().split('\n')) {
          const pid = Number(line.split(' ')[1])
          try {
            process.kill(pid, 'SIGKILL')
          } catch {}
        }
      }
      rmSync(directory, {recursive: true, force: true})
    }
  },
  orphanTestTimeout,
)

describe('thumbjar run', () => {
  test('prepares the language it is given and runs only the file it is given, under that file’s cap', async () => {
    expect([
      await controlledRun({
        file: 'android/tests/ja.test.ts',
        prep: 0,
        tests: 0,
        getState: 'device',
      }),
      await controlledRun({
        file: 'android/tests/en-textarea.test.ts',
        prep: 0,
        tests: 0,
        getState: 'device',
      }),
    ]).toEqual([
      {
        status: 0,
        calls: [
          'pnpm exec thumbjar prepare --keyboard ja --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
          'run/tests vitest.android.config.ts ja android/tests/ja.test.ts',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: [
          'http server',
          `tests start, android/tests/ja.test.ts under ${deviceTestFileSeconds(3)} seconds`,
          'tests rc=0',
        ],
        timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
      },
      {
        status: 0,
        calls: [
          'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
          'run/tests vitest.android.config.ts en android/tests/en-textarea.test.ts',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: [
          'http server',
          `tests start, android/tests/en-textarea.test.ts under ${deviceTestFileSeconds(1)} seconds`,
          'tests rc=0',
        ],
        timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
      },
    ])
  })

  test('uses the given port in the page URL, the serve command, and the child environment', async () => {
    const result = await controlledRun({
      file: 'android/tests/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      port: '9000',
    })
    expect(result.calls[0]).toEqual(
      'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:9000/index.html --out-dir android/out --booted BOOTED',
    )
  })

  test("finds the one device project that includes the file, without running the config's global setup, closes Vitest before the prep, and serves the page's directory", async () => {
    expect(
      await controlledRun({
        file: 'android/tests/en kyou.test.ts',
        prep: 0,
        tests: 0,
        getState: 'device',
        config: vitestConfig([
          // Not a device project, though it includes every file.
          `{test:{name:'unit',include:['**/*.test.ts']}}`,
          deviceProject('ja', 'tests/ja.test.ts'),
          deviceProject('en', 'tests/en*.test.ts', {
            page: 'dist/app/my page#1.html',
          }),
        ]),
      }),
    ).toEqual({
      status: 0,
      setupRan: false,
      closed: true,
      closedAtPrep: true,
      leakedAtPrep: [],
      served: 'android/dist/app',
      serverStopped: true,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/my%20page%231.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/en kyou.test.ts',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        `tests start, android/tests/en kyou.test.ts under ${deviceTestFileSeconds(3)} seconds`,
        'tests rc=0',
      ],
      timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
    })
  })

  test('resolves the page and out against the top-level Vitest root, not the root of the project that matched', async () => {
    const result = await controlledRun({
      file: 'android/tests/nested/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      config: vitestConfig([
        deviceProject('en', '*.test.ts').replace(
          '{test:{',
          `{root:fileURLToPath(new URL('android/tests/nested', import.meta.url)),test:{`,
        ),
      ]),
    })
    expect({
      status: result.status,
      served: result.served,
      calls: result.calls.slice(0, 2),
    }).toEqual({
      status: 0,
      served: 'android/dist',
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/nested/en.test.ts',
      ],
    })
  })

  test('runs only the given file in its project, not a sibling whose path starts with it', async () => {
    const ran = (name: string) =>
      `import {appendFileSync} from 'node:fs'
import {test} from 'vitest'
test('${name}', () => appendFileSync(new URL('../../ran', import.meta.url), '${name}\\n'))
`
    const result = await controlledRun({
      file: 'android/tests/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      realVitest: true,
      config: vitestConfig([deviceProject('en', 'tests/en*.ts')]),
      files: {
        'android/tests/en.test.ts': ran('en.test.ts'),
        'android/tests/en.test.ts.extra.test.ts': ran(
          'en.test.ts.extra.test.ts',
        ),
      },
    })
    expect({
      status: result.status,
      ran: result.ran,
      phases: result.phases,
    }).toEqual({
      status: 0,
      ran: ['en.test.ts'],
      phases: [
        'http server',
        `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(1)} seconds`,
        'tests rc=0',
      ],
    })
  })

  test('finds the device project when the working directory, config and file are reached through a symlink', async () => {
    const result = await controlledRun({
      file: 'android/tests/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      realVitest: true,
      throughSymlink: true,
      files: {
        'android/tests/en.test.ts': `import {test} from 'vitest'
test('passes', () => {})
`,
      },
    })
    expect({status: result.status, phases: result.phases}).toEqual({
      status: 0,
      phases: [
        'http server',
        `tests start, <dir>/android/tests/en.test.ts under ${deviceTestFileSeconds(1)} seconds`,
        'tests rc=0',
      ],
    })
  })

  test('fails the test stage when a test in the file fails', async () => {
    const result = await controlledRun({
      file: 'android/tests/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      realVitest: true,
      config: vitestConfig([deviceProject('en', 'tests/en.test.ts')]),
      files: {
        'android/tests/en.test.ts': `import {expect, test} from 'vitest'
test('fails', () => expect(1).toEqual(2))
`,
      },
    })
    expect({
      status: result.status,
      phases: result.phases,
      timing: result.timing,
    }).toEqual({
      status: 1,
      phases: [
        'http server',
        `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(1)} seconds`,
        'tests rc=1',
        'device check: device',
      ],
      timing: ['BOOTED', 'CHECKED device', 'DONE'],
    })
  })

  test('fails before any device work when no device project, or more than one, includes the file, when its project is iOS or its page is missing', async () => {
    const failure = (config: string, file = 'android/tests/en.test.ts') =>
      controlledRun({file, prep: 0, tests: 0, getState: 'device', config})
    expect([
      await failure(
        vitestConfig([`{test:{name:'unit',include:['tests/*.test.ts']}}`]),
      ),
      await failure(vitestConfig(), 'android/tests/missing.test.ts'),
      await failure(
        vitestConfig([
          deviceProject('en', 'tests/*.test.ts'),
          deviceProject('ja', 'tests/en.test.ts'),
        ]),
      ),
      await failure(
        vitestConfig([
          deviceProject('en', 'tests/en.test.ts', {device: 'ios'}),
        ]),
      ),
      await failure(
        vitestConfig([
          deviceProject('en', 'tests/en.test.ts', {page: 'build/index.html'}),
        ]),
      ),
    ]).toEqual(
      [
        'no device project in vitest.android.config.ts includes android/tests/en.test.ts',
        `no test file at ${'<dir>'}/android/tests/missing.test.ts`,
        'android/tests/en.test.ts is in more than one device project: en, ja',
        'android/tests/en.test.ts is in the iOS project ios-en; thumbjar run drives Android only, see docs/ios.md',
        "project en's page build/index.html is not at <dir>/android/build/index.html; build it first",
      ].map((reason) => ({
        status: 1,
        setupRan: false,
        closed: true,
        calls: [],
        phases: [
          `PREP FAILED: find the device project of ${reason.startsWith('no test file') ? 'android/tests/missing.test.ts' : 'android/tests/en.test.ts'} in vitest.android.config.ts: ${reason}`,
        ],
        timing: ['BOOTED', 'CHECKED skipped'],
      })),
    )
  })

  test('fails before any device work, with the diagnostics in out under the working directory, when the config does not load', async () => {
    expect(
      await controlledRun({
        file: 'android/tests/en.test.ts',
        prep: 0,
        tests: 0,
        getState: 'device',
        config: "throw new Error('broken config')\n",
        out: 'out',
      }),
    ).toEqual({
      status: 1,
      setupRan: false,
      closed: false,
      calls: [],
      phases: [
        'PREP FAILED: find the device project of android/tests/en.test.ts in vitest.android.config.ts: broken config',
      ],
      timing: ['BOOTED', 'CHECKED skipped'],
    })
  })

  test("reads the config in the environment Vitest's CLI gives the test stage, and leaves it out of the run", async () => {
    const result = await controlledRun({
      file: 'android/tests/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      config: `const cli = process.env.VITEST === 'true' && process.env.TEST === 'true' && process.env.NODE_ENV === 'test'
${vitestConfig([deviceProject('en', 'tests/en.test.ts', {page: 'dist/development.html'}).replace('"dist/development.html"', "cli ? 'dist/index.html' : 'dist/development.html'")])}`,
    })
    expect({
      status: result.status,
      leakedAtPrep: result.leakedAtPrep,
      prep: result.calls[0],
    }).toEqual({
      status: 0,
      leakedAtPrep: [],
      prep: 'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
    })
  })

  test('fails before any device work when Vitest does not resolve the config within the deadline', async () => {
    const pageUrlSeconds = 1
    const started = Date.now()
    const result = await controlledRun({
      file: 'android/tests/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      config: HANGING_CONFIG,
      pageUrlSeconds,
      out: 'out',
    })
    expect({
      ...result,
      inTime:
        Date.now() - started <
        (pageUrlSeconds + COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) * 1000,
    }).toEqual({
      status: 1,
      setupRan: false,
      closed: false,
      calls: [],
      phases: [
        'PREP FAILED: find the device project of android/tests/en.test.ts in vitest.android.config.ts: Vitest did not resolve the config within 1 seconds',
      ],
      timing: ['BOOTED', 'CHECKED skipped'],
      inTime: true,
    })
  }, 15_000)

  test('stops the page server after a failed prep', async () => {
    const result = await controlledRun({
      file: 'android/tests/ja.test.ts',
      prep: 1,
      tests: 0,
      getState: 'device',
      config: vitestConfig(),
    })
    expect({
      status: result.status,
      served: result.served,
      serverStopped: result.serverStopped,
    }).toEqual({status: 1, served: 'android/dist', serverStopped: true})
  })

  test('reads vitest.config.ts unless given --config, and ignores the flags the Android action still passes', () => {
    const expected = {
      status: 0,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.config.ts en android/tests/en.test.ts',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(3)} seconds`,
        'tests rc=0',
      ],
      timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
    }
    const options = {
      file: 'android/tests/en.test.ts',
      configFile: 'vitest.config.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
    } as const
    expect([
      runOnDevice(options),
      runOnDevice({...options, legacy: true}),
    ]).toEqual([expected, expected])
  }, 60_000)

  test('reads `adb get-state` once the failed test stage ended, and leaves a reachable device unmarked', async () => {
    expect(
      await controlledRun({
        file: 'android/tests/en.test.ts',
        prep: 0,
        tests: 1,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/en.test.ts',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(3)} seconds`,
        'tests rc=1',
        'device check: device',
      ],
      timing: ['BOOTED', 'CHECKED device', 'DONE'],
    })
  })

  test('marks the device lost when adb has none once the failed test stage ended', async () => {
    expect(
      await controlledRun({
        file: 'android/tests/en.test.ts',
        prep: 0,
        tests: 1,
        getState: 'none',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/en.test.ts',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(3)} seconds`,
        'tests rc=1',
        'device check: lost',
      ],
      timing: ['BOOTED', 'CHECKED lost', 'DONE'],
    })
  })

  test('reads `adb get-state` once a failed prep ended, and runs no tests', async () => {
    expect([
      await controlledRun({
        file: 'android/tests/ja.test.ts',
        prep: 1,
        tests: 0,
        getState: 'device',
      }),
      await controlledRun({
        file: 'android/tests/ja.test.ts',
        prep: 1,
        tests: 0,
        getState: 'none',
      }),
    ]).toEqual([
      {
        status: 1,
        calls: [
          'pnpm exec thumbjar prepare --keyboard ja --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
          'adb get-state',
        ],
        phases: ['http server', 'device check: device'],
        timing: ['BOOTED', 'CHECKED device'],
      },
      {
        status: 1,
        calls: [
          'pnpm exec thumbjar prepare --keyboard ja --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
          'adb get-state',
        ],
        phases: ['http server', 'device check: lost'],
        timing: ['BOOTED', 'CHECKED lost'],
      },
    ])
  })
})

describe('thumbjar run when the test stage cap cannot be read', () => {
  test('skips the device check and runs no device work for a file with no tests', async () => {
    expect(
      await controlledRun({
        file: 'android/tests/empty.test.ts',
        prep: 0,
        tests: 0,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [],
      phases: [
        'PREP FAILED: read the test stage timeout for android/tests/empty.test.ts',
      ],
      timing: ['BOOTED', 'CHECKED skipped'],
    })
  })
})

describe('thumbjar run after a prep that named its failure', () => {
  test("records the prep's reason for the job summary before the device check, and runs no tests", async () => {
    expect(
      await controlledRun({
        file: 'android/tests/ja.test.ts',
        prep: 1,
        prepFailure: 'japanese dictionary check, see ja-dictionary.log',
        tests: 0,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard ja --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'adb get-state',
      ],
      phases: [
        'http server',
        'PREP FAILED: japanese dictionary check, see ja-dictionary.log',
        'device check: device',
      ],
      timing: [
        'BOOTED',
        'PREP FAILED: japanese dictionary check, see ja-dictionary.log',
        'CHECKED device',
      ],
    })
  })

  test("marks a prep that exited 3, Gboard's Japanese dictionary never loaded, after its reason and before the device check, and runs no tests", async () => {
    expect(
      await controlledRun({
        file: 'android/tests/ja.test.ts',
        prep: 3,
        prepFailure: NEVER_LOADED,
        tests: 0,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard ja --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'adb get-state',
      ],
      phases: [
        'http server',
        `PREP FAILED: ${NEVER_LOADED}`,
        'device check: device',
      ],
      timing: [
        'BOOTED',
        `PREP FAILED: ${NEVER_LOADED}`,
        'PREP DICTIONARY_NOT_LOADED',
        'CHECKED device',
      ],
    })
  })
})

describe('thumbjar run on the retry after adb lost the device', () => {
  test("records no reason for a prep that named none, though `phases.log` holds the first boot's", async () => {
    expect(
      await controlledRun({
        file: 'android/tests/ja.test.ts',
        earlierPhases: [
          'http server',
          `PREP FAILED: ${NEVER_LOADED}`,
          'device check: lost',
        ],
        prep: 1,
        tests: 0,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard ja --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'adb get-state',
      ],
      phases: [
        'http server',
        `PREP FAILED: ${NEVER_LOADED}`,
        'device check: lost',
        'http server',
        'device check: device',
      ],
      timing: ['BOOTED', 'CHECKED device'],
    })
  })
})

describe('thumbjar run cut off by its run step', () => {
  test('leaves a run the step stopped during the tests, before its device check, without `CHECKED`', async () => {
    expect(
      await interruptOnDevice({
        file: 'android/tests/en.test.ts',
        stopAt: 'tests',
        getState: 'device',
      }),
    ).toEqual({
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/en.test.ts',
      ],
      timing: ['BOOTED'],
    })
  })

  test('stops the script with the `thumbjar` process when only that process is stopped, so no device check follows', async () => {
    expect(
      await interruptOnDevice({
        file: 'android/tests/en.test.ts',
        stopAt: 'tests',
        getState: 'device',
      }),
    ).toEqual({
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/en.test.ts',
      ],
      timing: ['BOOTED'],
    })
  })

  test('keeps the verdict of a device check the step stopped while it logged it', async () => {
    expect([
      await interruptOnDevice({
        file: 'android/tests/en.test.ts',
        stopAt: 'device check log',
        getState: 'device',
      }),
      await interruptOnDevice({
        file: 'android/tests/en.test.ts',
        stopAt: 'device check log',
        getState: 'none',
      }),
    ]).toEqual([
      {
        calls: [
          'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
          'run/tests vitest.android.config.ts en android/tests/en.test.ts',
          'adb get-state',
        ],
        timing: ['BOOTED', 'CHECKED device'],
      },
      {
        calls: [
          'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
          'run/tests vitest.android.config.ts en android/tests/en.test.ts',
          'adb get-state',
        ],
        timing: ['BOOTED', 'CHECKED lost'],
      },
    ])
  })
})

describe('thumbjar run with a device check that never completes', () => {
  test('records no `CHECKED` when the check runs past its own timeout', () => {
    expect(
      runOnDevice({
        file: 'android/tests/en.test.ts',
        prep: 0,
        tests: 1,
        getState: 'stalled',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/en.test.ts',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(3)} seconds`,
        'tests rc=1',
        'device check: unchecked',
      ],
      timing: ['BOOTED', 'DONE'],
    })
  }, 30_000)

  test('records no `CHECKED` when `adb get-state` hangs past the check’s limit', () => {
    expect(
      runOnDevice({
        file: 'android/tests/en.test.ts',
        prep: 0,
        tests: 1,
        getState: 'hung',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en --page-url http://localhost:8765/index.html --out-dir android/out --booted BOOTED',
        'run/tests vitest.android.config.ts en android/tests/en.test.ts',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(3)} seconds`,
        'tests rc=1',
        'device check: unchecked',
      ],
      timing: ['BOOTED', 'DONE'],
    })
  }, 30_000)
})

test('logs a missing consumer Vitest and completes the failed-stage diagnostics', async () => {
  const result = await controlledRun({
    file: 'android/tests/en.test.ts',
    prep: 0,
    tests: 0,
    getState: 'device',
    missingVitest: true,
  })
  expect({
    status: result.status,
    phases: result.phases,
    timing: result.timing,
    reason: result.vitestReason,
    diagnostics: result.diagnostics,
  }).toEqual({
    status: 1,
    phases: [
      'http server',
      `tests start, android/tests/en.test.ts under ${deviceTestFileSeconds(3)} seconds`,
      'tests rc=1',
      'device check: device',
    ],
    timing: ['BOOTED', 'CHECKED device', 'DONE'],
    reason: "Unable to start Vitest: Cannot find module 'vitest/node'",
    diagnostics: true,
  })
})

test('returns 1 when run is stopped by SIGTERM', async () => {
  await interruptOnDevice({
    file: 'android/tests/en.test.ts',
    stopAt: 'tests',
    getState: 'device',
    signal: 'SIGTERM',
    tests: 0,
  })
  expect(lastRunExit).toEqual(1)
}, 15_000)

test('returns 1 when run is stopped by SIGINT', async () => {
  await interruptOnDevice({
    file: 'android/tests/en.test.ts',
    stopAt: 'tests',
    getState: 'device',
    signal: 'SIGINT',
    tests: 0,
  })
  expect(lastRunExit).toEqual(1)
}, 15_000)

test('returns 1 when run is stopped by SIGINT while Vitest resolves the config', async () => {
  const started = Date.now()
  const result = await controlledRun(
    {
      file: 'android/tests/en.test.ts',
      prep: 0,
      tests: 0,
      getState: 'device',
      config: HANGING_CONFIG,
      out: 'out',
    },
    {stopAt: 'page url', signal: 'SIGINT'},
  )
  expect({
    status: result.status,
    calls: result.calls,
    phases: result.phases,
    timing: result.timing,
    inTime:
      Date.now() - started < (COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) * 1000,
  }).toEqual({
    status: 1,
    calls: [],
    phases: [''],
    timing: ['BOOTED'],
    inTime: true,
  })
}, 15_000)

describe('the test stage worker', () => {
  const testStage = (config: string, project: string) => {
    const directory = realpathSync(
      mkdtempSync(join(tmpdir(), 'thumbjar-tests-')),
    )
    try {
      deviceTree(directory, config)
      const result = childProcesses.spawnSync(
        process.execPath,
        [
          processes.entry('run/tests'),
          createRequire(import.meta.url).resolve('vitest/node'),
          join(directory, 'vitest.android.config.ts'),
          project,
          join(directory, 'android/tests/en.test.ts'),
        ],
        {cwd: directory, encoding: 'utf8'},
      )
      return result.status
    } finally {
      rmSync(directory, {recursive: true, force: true})
    }
  }

  test('exits non-zero for a project the config does not have', () => {
    expect(
      testStage(vitestConfig([deviceProject('en', 'tests/en.test.ts')]), 'ja'),
    ).not.toEqual(0)
  })

  test('exits non-zero when Vitest throws before it runs the file', () => {
    expect(
      testStage(
        vitestConfig([
          deviceProject('en', 'tests/en.test.ts').replace(
            "globalSetup:['../global-setup.mjs']",
            "globalSetup:['../missing-setup.mjs']",
          ),
        ]),
        'en',
      ),
    ).not.toEqual(0)
  })
})

function runOnDevice(options: {
  file: string
  /** The source of the run's Vitest config, `vitestConfig()` unless given. */
  config?: string
  /** The config file's name; `vitest.config.ts` is passed as no `--config` at all. */
  configFile?: string
  /** Pass the flags the current Android action passes, which the project now gives. */
  legacy?: boolean
  /** The page URL read's deadline, `PAGE_URL_READ_SECONDS` unless given. */
  pageUrlSeconds?: number
  /** The lines an earlier boot's run left in `phases.log`, as the retry finds them. */
  earlierPhases?: string[]
  port?: string
  prep: number
  missingVitest?: boolean
  /** The PREP FAILED line's reason the fake prep logs to `phases.log`, as `thumbjar prepare` does. */
  prepFailure?: string
  tests: number
  getState: 'device' | 'none' | 'stalled' | 'hung'
}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-run-')))
  const configFile = options.configFile ?? 'vitest.android.config.ts'
  try {
    const bin = join(directory, 'bin')
    const calls = join(directory, 'calls.log')
    deviceTree(directory, options.config, configFile)
    if (options.earlierPhases !== undefined) {
      mkdirSync(join(directory, 'android/out'))
      writeFileSync(
        join(directory, 'android/out/phases.log'),
        options.earlierPhases
          .map((line) => `PHASE 00:00:00 ${line}\n`)
          .join(''),
      )
    }
    writeFileSync(
      join(bin, 'commands.sh'),
      `#!/usr/bin/env bash
case "$*" in
  "exec thumbjar serve"*) exit 0 ;;
  "exec thumbjar prepare"*)
    echo "pnpm $*" >> ${calls}
    ${options.prepFailure === undefined ? '' : `printf 'PHASE 00:00:00 PREP FAILED: %s\\n' ${shellString(options.prepFailure)} >> android/out/phases.log`}
    exit ${options.prep}
    ;;
  "run/tests"*) echo "$*" >> ${calls}; exit ${options.tests} ;;
esac
`,
    )
    writeFileSync(
      join(bin, 'adb'),
      `#!/usr/bin/env bash
case "$*" in
  "logcat -v time") exit 0 ;;
  get-state)
    echo "adb $*" >> ${calls}
    echo '* daemon not running; starting now at tcp:5037' >&2
    ${getStateAnswer(options.getState)}
    ;;
  *) echo "adb $*" >> ${calls} ;;
esac
`,
    )
    chmodSync(join(bin, 'commands.sh'), 0o755)
    chmodSync(join(bin, 'adb'), 0o755)

    const result = childProcesses.spawnSync(
      process.execPath,
      [
        runBootstrap(directory, options),
        'run',
        options.file,
        ...(configFile === 'vitest.config.ts' ? [] : ['--config', configFile]),
        ...(options.legacy
          ? [
              '--keyboard',
              'ja',
              '--page-dir',
              'elsewhere',
              '--project',
              'device',
              '--out-dir',
              'android/out',
            ]
          : []),
      ],
      {
        cwd: directory,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          NODE_PATH: '',
          THUMBJAR_KEYBOARD: undefined,
          THUMBJAR_OUT_DIR: undefined,
          THUMBJAR_PAGE_URL: undefined,
          THUMBJAR_PAGE_PORT: undefined,
          THUMBJAR_BOOTED: undefined,
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${join(directory, 'hooks.mjs')}`,
        },
      },
    )
    const out = join(directory, 'android/out')
    const booted = /^BOOTED at (\d+)$/m.exec(
      readFileSync(join(out, 'timing.txt'), 'utf8'),
    )?.[1]
    return {
      status: result.status,
      ...(options.missingVitest
        ? {
            vitestReason: readFileSync(join(out, 'vitest.log'), 'utf8').split(
              '\n',
            )[0],
            diagnostics: existsSync(join(out, 'final.png')),
          }
        : {}),
      calls: existsSync(calls)
        ? readFileSync(calls, 'utf8')
            .trimEnd()
            .split('\n')
            .map((call) =>
              call
                .replace(` --booted ${booted}`, ' --booted BOOTED')
                .replaceAll(`${directory}/`, ''),
            )
        : [],
      phases: readFileSync(join(out, 'phases.log'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => line.replace(/^PHASE \d\d:\d\d:\d\d /, '')),
      timing: readFileSync(join(out, 'timing.txt'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => line.replace(/ at \d+$/, '')),
    }
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
}

async function interruptOnDevice(options: {
  file: string
  stopAt: 'tests' | 'device check log' | 'page url'
  getState: 'device' | 'none'
  signal?: 'SIGTERM' | 'SIGINT'
  tests?: number
}) {
  const signals = (['SIGTERM', 'SIGINT', 'SIGHUP'] as const).map((signal) => ({
    signal,
    handlers: process.listeners(signal),
  }))
  onTestFinished(() => {
    try {
      for (const {signal, handlers} of signals) {
        expect(
          process
            .listeners(signal)
            .every((handler) => handlers.includes(handler)),
        ).toEqual(true)
      }
    } finally {
      for (const {signal, handlers} of signals) {
        for (const handler of process.listeners(signal)) {
          if (!handlers.includes(handler)) {
            process.off(signal, handler)
          }
        }
      }
    }
  })
  const result = await controlledRun(
    {...options, prep: 0, tests: options.tests ?? 1},
    options,
  )
  lastRunExit = result.status
  return {calls: result.calls, timing: result.timing}
}

function runBootstrap(
  directory: string,
  options: {
    port?: string
    missingVitest?: boolean
    realVitest?: boolean
  },
) {
  const port = options.port ?? '8765'
  writeFileSync(
    join(directory, 'environment.mjs'),
    `import {deepStrictEqual} from 'node:assert'
const keys=['THUMBJAR_RUN_CAP','THUMBJAR_RUN_CHECK','THUMBJAR_KEYBOARD','THUMBJAR_OUT_DIR','THUMBJAR_PAGE_URL','THUMBJAR_PAGE_PORT','THUMBJAR_BOOTED']
deepStrictEqual(Object.fromEntries(keys.map(key=>[key,process.env[key]??null])),{
  THUMBJAR_RUN_CAP:${JSON.stringify(fileURLToPath(new URL('cap.ts', import.meta.url)))},
  THUMBJAR_RUN_CHECK:${JSON.stringify(fileURLToPath(new URL('check.ts', import.meta.url)))},
  THUMBJAR_KEYBOARD:null,THUMBJAR_OUT_DIR:null,THUMBJAR_PAGE_URL:null,THUMBJAR_PAGE_PORT:${JSON.stringify(port)},THUMBJAR_BOOTED:null
})
`,
  )
  const dispatch = join(directory, 'dispatch.mjs')
  const fixture = join(directory, 'bin/commands.sh')
  writeFileSync(
    dispatch,
    `import ${JSON.stringify(join(directory, 'environment.mjs'))}
import {spawnSync} from 'node:child_process'
import {deepStrictEqual} from 'node:assert'
import {join, relative} from 'node:path'
const args=process.argv.slice(2)
const out=join(process.cwd(),'android/out')
if(args[0]==='serve'){
  deepStrictEqual(args[1],join(process.cwd(),'android/dist'))
  args[1]=relative(process.cwd(),args[1])
}else{
  const index=args.indexOf('--out-dir')+1
  deepStrictEqual(args[index],out)
  args[index]=relative(process.cwd(),args[index])
}
const result = spawnSync('/bin/bash', [${JSON.stringify(fixture)}, 'exec', 'thumbjar', ...args], {stdio: 'inherit'})
process.exit(result.status ?? 1)
`,
  )
  const vitest = join(directory, 'node_modules/vitest')
  mkdirSync(vitest, {recursive: true})
  writeFileSync(
    join(vitest, 'package.json'),
    JSON.stringify({
      name: 'vitest',
      exports: {'./node': './node.mjs', './package.json': './package.json'},
    }),
  )
  // The test stage imports it with the config, project and file in its arguments.
  writeFileSync(
    join(vitest, 'node.mjs'),
    `import ${JSON.stringify(join(directory, 'environment.mjs'))}
import {spawnSync} from 'node:child_process'
const result = spawnSync('/bin/bash', [${JSON.stringify(fixture)}, 'run/tests', ...process.argv.slice(3)], {stdio: 'inherit'})
process.exit(result.status ?? 1)
`,
  )
  if (options.missingVitest || options.realVitest) {
    rmSync(vitest, {recursive: true, force: true})
  }
  if (options.realVitest) {
    symlinkSync(
      dirname(createRequire(import.meta.url).resolve('vitest/package.json')),
      vitest,
    )
  }
  const main = fileURLToPath(new URL('../bin.ts', import.meta.url))
  const hooks = join(directory, 'hooks.mjs')
  writeFileSync(
    hooks,
    `import {registerHooks} from 'node:module'
registerHooks({load(url,context,next){
  if(url===${JSON.stringify(new URL('../bin.ts', import.meta.url).href)} && ['serve','prepare'].includes(process.argv[2])) return {format:'module',shortCircuit:true,source:${JSON.stringify(`await import(${JSON.stringify(dispatch)})`)}}
  return next(url,context)
}})
`,
  )
  return main
}

function shellString(text: string) {
  return `'${text.replaceAll("'", "'\\''")}'`
}

function getStateAnswer(state: 'device' | 'none' | 'stalled' | 'hung') {
  if (state === 'device') {
    return 'echo device'
  }
  if (state === 'none') {
    return "echo 'error: no devices/emulators found' >&2; exit 1"
  }
  if (state === 'hung') {
    return 'exec sleep 60'
  }
  // Stops the checker that asked, so only its own timeout ends it.
  return 'kill -STOP $PPID; echo offline'
}

/** What Vitest's CLI sets before it resolves the config, Vite's `NODE_ENV` included. */
const CLI_ENVIRONMENT = ['NODE_ENV', 'VITEST', 'TEST']

/** A config whose plugin's `config` hook leaves `hanging`, then never settles and keeps its process alive. */
const HANGING_CONFIG = `import {writeFileSync} from 'node:fs'
export default {plugins:[{name:'hangs',config(){writeFileSync(new URL('hanging', import.meta.url),'');setInterval(()=>{},1000);return new Promise(()=>{})}}],test:{projects:[${deviceProject('en', 'tests/en.test.ts')}]}}
`

/** A project as `deviceProject` returns it, here for files under `android/tests`, the Vitest root. */
function deviceProject(
  keyboard: string,
  include: string,
  {device = 'android', page = 'dist/index.html'} = {},
) {
  return `{test:{name:${JSON.stringify(device === 'ios' ? `ios-${keyboard}` : keyboard)},include:[${JSON.stringify(include)}],globalSetup:['../global-setup.mjs'],provide:{thumbjar:{version:2,device:${JSON.stringify(device)},keyboard:${JSON.stringify(keyboard)},page:${JSON.stringify(page)}}}}}`
}

const DEVICE_PROJECTS = [
  deviceProject('en', 'tests/{en,empty}*.test.ts'),
  deviceProject('ja', 'tests/ja.test.ts'),
]

/**
 * The run's Vitest config, with its root at `android`, apart from the working directory and the config's own: its
 * global setup leaves `setup-ran` and its plugin leaves `closed` once Vitest closes, so a run can show it read the
 * config without running setup and closed Vitest after.
 */
function vitestConfig(projects = DEVICE_PROJECTS) {
  return `import {writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
export default {root:fileURLToPath(new URL('android', import.meta.url)),plugins:[{name:'closed',closeBundle(){writeFileSync(new URL('closed', import.meta.url),'')}}],test:{projects:[${projects.join(',')}]}}
`
}

function deviceTree(
  directory: string,
  config = vitestConfig(),
  configFile = 'vitest.android.config.ts',
) {
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}')
  writeFileSync(join(directory, configFile), config)
  writeFileSync(
    join(directory, 'global-setup.mjs'),
    `import {writeFileSync} from 'node:fs'
export default () => writeFileSync(new URL('setup-ran', import.meta.url), '')
`,
  )
  mkdirSync(join(directory, 'bin'))
  mkdirSync(join(directory, 'android/tests/nested'), {recursive: true})
  mkdirSync(join(directory, 'android/dist/app'), {recursive: true})
  for (const page of ['index.html', 'app/my page#1.html']) {
    writeFileSync(join(directory, 'android/dist', page), '<!doctype html>')
  }
  writeFileSync(join(directory, 'android/tests/empty.test.ts'), '')
  for (const file of ['ja', 'en', 'en-textarea', 'en kyou', 'nested/en']) {
    writeFileSync(
      join(directory, `android/tests/${file}.test.ts`),
      "test('foo', () => {})\n".repeat(file === 'en-textarea' ? 1 : 3),
    )
  }
}

async function controlledRun(
  options: Parameters<typeof runOnDevice>[0] & {
    /** Where the run writes its diagnostics, relative to the working directory. */
    out?: string
    /** Run the test stage with this package's Vitest rather than recording it. */
    realVitest?: boolean
    /** Files written over the device tree's, relative to the working directory. */
    files?: Record<string, string>
    /** Work in a symlink to the run's directory, and pass the config and file as absolute paths through it. */
    throughSymlink?: boolean
  },
  interruption?: {
    stopAt: 'tests' | 'device check log' | 'page url'
    signal?: 'SIGTERM' | 'SIGINT'
  },
) {
  const reached = Promise.withResolvers<void>()
  const failure = Promise.withResolvers<never>()
  let heldStageAborted = false
  let holdingStage = false
  let removeHeldAbort = () => {}
  let running: ReturnType<typeof run> | undefined
  const signal = interruption?.signal ?? 'SIGTERM'
  const earlierHandlers = new Set(process.listeners(signal))
  const real = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-run-')))
  const directory = options.throughSymlink ? `${real}-link` : real
  if (options.throughSymlink) {
    symlinkSync(real, directory)
  }
  const out = join(directory, options.out ?? 'android/out')
  const calls: string[] = []
  let served: string | undefined
  let serverSignal: AbortSignal | undefined
  let closedAtPrep: boolean | undefined
  let leakedAtPrep: string[] | undefined
  const argv = process.argv
  const exitCode = process.exitCode
  try {
    deviceTree(directory, options.config)
    for (const [file, source] of Object.entries(options.files ?? {})) {
      writeFileSync(join(directory, file), source)
    }
    runBootstrap(directory, options)
    mkdirSync(out, {recursive: true})
    if (options.earlierPhases !== undefined) {
      writeFileSync(
        join(out, 'phases.log'),
        options.earlierPhases
          .map((line) => `PHASE 00:00:00 ${line}\n`)
          .join(''),
      )
    }
    for (const name of [
      'THUMBJAR_KEYBOARD',
      'THUMBJAR_OUT_DIR',
      'THUMBJAR_PAGE_URL',
      'THUMBJAR_PAGE_PORT',
      'THUMBJAR_BOOTED',
    ]) {
      vi.stubEnv(name, undefined)
    }
    vi.stubEnv('NODE_PATH', '')
    // Unset, as they are for `thumbjar run` from a shell or CI. Vitest's CLI sets all three, and Vite `NODE_ENV`.
    for (const name of CLI_ENVIRONMENT) {
      vi.stubEnv(name, undefined)
    }
    Reflect.get(Module, '_initPaths')()
    vi.spyOn(process, 'cwd').mockReturnValue(directory)
    // Stubs the logcat recorder only; the page URL read's guard and reader really run.
    vi.spyOn(childProcesses, 'spawn').mockImplementation(((
      command: string,
      args: readonly string[],
      settings: childProcesses.SpawnOptions,
    ) =>
      args[0] === processes.entry('run/logcat')
        ? new childProcesses.ChildProcess()
        : realSpawn(command, args, settings)) as typeof childProcesses.spawn)
    vi.spyOn(childProcesses, 'spawnSync').mockImplementation(
      (command, args = []) => {
        expect([command, ...args]).toEqual(['adb', 'get-state'])
        calls.push(`${command} ${args.join(' ')}`)
        return {
          pid: 0,
          output: [null, null, null],
          status: options.getState === 'device' ? 0 : 1,
          signal: null,
          stdout: options.getState === 'device' ? 'device\n' : '',
          stderr: `* daemon not running; starting now at tcp:5037\n${
            options.getState === 'device'
              ? ''
              : 'error: no devices/emulators found\n'
          }`,
        }
      },
    )
    const realExecute = processes.execute
    vi.spyOn(processes, 'execute').mockImplementation(
      async (command, args, settings) => {
        settings.signal?.throwIfAborted()
        expect(settings.env?.THUMBJAR_RUN_CAP).toEqual(
          processes.entry('run/cap'),
        )
        expect(settings.env?.THUMBJAR_RUN_CHECK).toEqual(
          processes.entry('run/check'),
        )
        for (const name of [
          'THUMBJAR_KEYBOARD',
          'THUMBJAR_OUT_DIR',
          'THUMBJAR_PAGE_URL',
          'THUMBJAR_BOOTED',
        ]) {
          expect(settings.env?.[name]).toEqual(undefined)
        }
        expect(settings.env?.THUMBJAR_PAGE_PORT).toEqual(options.port ?? '8765')
        if (args[0] === processes.entry('run/project')) {
          if (interruption?.stopAt === 'page url') {
            settings.signal?.addEventListener(
              'abort',
              () => {
                heldStageAborted = true
              },
              {once: true},
            )
            // Signal only once the config's hook hangs, so the stop interrupts it.
            void vi
              .waitFor(
                () =>
                  expect(existsSync(join(directory, 'hanging'))).toEqual(true),
                {timeout: 10_000},
              )
              .then(() => reached.resolve(), failure.reject)
          }
          return realExecute(command, args, settings)
        }
        let stdout = ''
        let status = 0
        if (
          args[0] === processes.entry('run/cap') ||
          args[0] === processes.entry('run/check')
        ) {
          const checker = args[0] === processes.entry('run/check')
          process.argv = [process.execPath, ...args]
          const output = vi
            .spyOn(process.stdout, 'write')
            .mockImplementation((chunk) => {
              stdout += chunk.toString()
              return true
            })
          try {
            vi.resetModules()
            if (checker) {
              await import('./check.ts')
            } else {
              await import('./cap.ts')
            }
          } catch (error) {
            if (checker) {
              throw error
            }
            status = 1
          } finally {
            output.mockRestore()
            process.argv = argv
          }
        } else if (args[1] === 'serve') {
          expect([args[0], ...args.slice(3)]).toEqual([
            processes.entry('bin'),
            '--port',
            options.port ?? '8765',
          ])
          served = relative(directory, args[2]!)
          serverSignal = settings.signal
        } else if (args[1] === 'prepare') {
          closedAtPrep = existsSync(join(directory, 'closed'))
          leakedAtPrep = CLI_ENVIRONMENT.filter(
            (name) =>
              process.env[name] !== undefined ||
              settings.env?.[name] !== undefined,
          )
          // Vitest realpaths the root that out is under.
          expect(args[args.indexOf('--out-dir') + 1]).toEqual(
            options.throughSymlink ? join(real, relative(directory, out)) : out,
          )
          calls.push(
            `pnpm exec thumbjar ${args
              .slice(1)
              .join(' ')
              .replace(out, 'android/out')
              .replace(/ --booted \d+$/, ' --booted BOOTED')}`,
          )
          if (options.prepFailure !== undefined) {
            appendFileSync(
              join(out, 'phases.log'),
              `PHASE 00:00:00 PREP FAILED: ${options.prepFailure}\n`,
            )
          }
          status = options.prep
        } else if (command === 'adb') {
          calls.push(`adb ${args.join(' ')}`)
        } else if (options.realVitest) {
          return realExecute(command, args, settings)
        } else {
          expect(args.slice(0, 2)).toEqual([
            processes.entry('run/tests'),
            join(directory, 'node_modules/vitest/node.mjs'),
          ])
          calls.push(
            `run/tests ${args.slice(2).join(' ').replaceAll(`${directory}/`, '')}`,
          )
          status = options.tests
          if (interruption !== undefined && settings.signal === undefined) {
            const error = new Error(
              'test stage execute did not receive the run abort signal',
            )
            error.name = 'MissingTestStageAbortSignal'
            failure.reject(error)
            throw error
          }
        }
        if (
          interruption !== undefined &&
          interruption.stopAt !== 'page url' &&
          (interruption.stopAt === 'device check log'
            ? args[0] === processes.entry('run/check')
            : command !== 'adb' &&
              args[0] !== processes.entry('run/cap') &&
              args[1] !== 'serve' &&
              args[1] !== 'prepare')
        ) {
          const stageSignal = settings.signal
          if (stageSignal === undefined) {
            const error = new Error(
              'held execute did not receive the run abort signal',
            )
            error.name = 'MissingHeldStageAbortSignal'
            failure.reject(error)
            throw error
          }
          stageSignal.throwIfAborted()
          holdingStage = true
          await new Promise<never>((_resolve, reject) => {
            const abort = () => {
              heldStageAborted = true
              holdingStage = false
              reject(stageSignal.reason)
            }
            stageSignal.addEventListener('abort', abort, {once: true})
            removeHeldAbort = () =>
              stageSignal.removeEventListener('abort', abort)
            reached.resolve()
          })
        }
        return {status, stdout, stderr: ''}
      },
    )
    running = run(
      {
        file: options.throughSymlink
          ? join(directory, options.file)
          : options.file,
        config: options.throughSymlink
          ? join(directory, 'vitest.android.config.ts')
          : 'vitest.android.config.ts',
        port: options.port ?? '8765',
      },
      options.pageUrlSeconds === undefined
        ? {}
        : {pageUrlSeconds: options.pageUrlSeconds},
    )
    if (interruption !== undefined) {
      await Promise.race([
        reached.promise,
        failure.promise,
        running.then(() => {
          throw new Error('run finished before reaching the held stage')
        }),
      ])
      const handlers = process
        .listeners(signal)
        .filter((handler) => !earlierHandlers.has(handler))
      expect(handlers.length).toEqual(1)
      handlers[0]!.call(process, signal)
      expect(heldStageAborted).toEqual(true)
    }
    const status = await running
    return {
      status,
      ...(options.realVitest && existsSync(join(directory, 'ran'))
        ? {
            ran: readFileSync(join(directory, 'ran'), 'utf8')
              .trimEnd()
              .split('\n'),
          }
        : {}),
      ...(options.config !== undefined
        ? {
            setupRan: existsSync(join(directory, 'setup-ran')),
            closed: existsSync(join(directory, 'closed')),
            ...(closedAtPrep === undefined
              ? {}
              : {
                  closedAtPrep,
                  leakedAtPrep,
                  served,
                  serverStopped: serverSignal?.aborted,
                }),
          }
        : {}),
      ...(options.missingVitest
        ? {
            vitestReason: readFileSync(join(out, 'vitest.log'), 'utf8').split(
              '\n',
            )[0],
            diagnostics: existsSync(join(out, 'final.png')),
          }
        : {}),
      calls,
      phases: (existsSync(join(out, 'phases.log'))
        ? readFileSync(join(out, 'phases.log'), 'utf8')
        : ''
      )
        .trimEnd()
        .split('\n')
        .map((line) =>
          line
            .replace(/^PHASE \d\d:\d\d:\d\d /, '')
            .replaceAll(directory, '<dir>'),
        ),
      timing: readFileSync(join(out, 'timing.txt'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => line.replace(/ at \d+$/, '')),
    }
  } finally {
    const handlers = process
      .listeners(signal)
      .filter((handler) => !earlierHandlers.has(handler))
    for (const handler of handlers) {
      handler.call(process, signal)
    }
    removeHeldAbort()
    if (!holdingStage) {
      await running?.catch(() => {})
    }
    process.argv = argv
    process.exitCode = exitCode
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    Reflect.get(Module, '_initPaths')()
    rmSync(directory, {recursive: true, force: true})
    rmSync(real, {recursive: true, force: true})
  }
}
