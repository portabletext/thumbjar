import * as childProcesses from 'node:child_process'
import {EventEmitter} from 'node:events'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {createServer, type ServerResponse} from 'node:http'
import {Module} from 'node:module'
import {createConnection} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname, join, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, onTestFinished, test, vi} from 'vitest'
import packageJson from '../../package.json' with {type: 'json'}
import {
  RUN_COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
  COMMAND_KILL_SECONDS,
  DIAGNOSTICS_SECONDS,
  KILL_GRACE_SECONDS,
  RUN_DEADLINE_SECONDS,
} from '../device/budget.ts'
import {processAlive} from '../process.test-support.ts'
import * as processes from '../process.ts'
import type {RanOn} from '../verdict.ts'
import type {Backend, StageContext} from './backend.ts'
import {DeviceError, type Device} from './backend.ts'
import {retryAfter as iosRetryAfter} from './ios/retry.ts'
import {run} from './run.ts'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
}))

// Taken before any test spies on it, so a spy a timed-out test left behind is never taken for it.
const realSpawn = childProcesses.spawn

// Every run starts a device, a page server and the command, each its own process, which takes seconds under
// the full suite's load.
vi.setConfig({testTimeout: 30_000})

let lastRunExit: number | null = null
// The PREP FAILED line `thumbjar prepare` logs for a real CI boot whose Gboard never loaded the dictionary.
const NEVER_LOADED =
  "Gboard's Japanese dictionary never loaded on this boot: Gboard 15.1.08.726012951-preload-x86_64 logged no `data_loader.cc` `New data is loaded` line for a `mozcdata-<version>.data` file within 360s of boot. It logged `Fallback to minimal engine`, and 2 downloads of `__MOZCPACK_mozcmain_ja_JP` were cancelled. The capture may also lack the line: the main buffer had dropped 2865 of its 9812 lines by the capture's first dump, so the capture may lack lines from boot on, its oldest kept line is from 26.9s after boot, so a load before then would not show. See ja-dictionary.log for the dictionary lines it saw."

// The clock a `frozen` run reads, 2023-11-14 22:13:20 UTC, the `BOOTED` the device it boots reports too.
const FROZEN_CLOCK = 1700000000

/** The command a run is given unless the test names one: a Vitest run of one file, as CI gives it. */
const COMMAND = ['vitest', 'run', 'tests/en.test.ts']

/**
 * The bound the logcat recorder is started with: the run's whole deadline, which the command runs under,
 * and the stages after it, each with its time to stop. An orphaned recorder stops itself at it.
 */
const orphanRecorderBound =
  RUN_DEADLINE_SECONDS +
  RUN_COMMAND_KILL_SECONDS +
  COMMAND_READ_SECONDS +
  COMMAND_KILL_SECONDS +
  DIAGNOSTICS_SECONDS +
  COMMAND_KILL_SECONDS

// How long the run gets to start every stage: the device choice, the prep, the server and the command.
const orphanStartSeconds = 15

// How long the stages the kill leaves behind get to go, their own time to stop and kill grace included.
const orphanStagesBound = RUN_COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS

const orphanTestTimeout = (orphanStartSeconds + orphanStagesBound + 20) * 1000

test(
  'bounds every stage after the run process group is killed',
  async () => {
    const directory = realpathSync(
      mkdtempSync(join(tmpdir(), 'thumbjar-orphan-')),
    )
    const pids = join(directory, 'pids')
    const logcatBound = orphanRecorderBound
    try {
      const bin = join(directory, 'bin')
      mkdirSync(bin)
      // The prep, the page server and the command, each recording its pid. The command spawns a descendant
      // of its own and ignores SIGTERM, as a worker pool that outlives its leader would.
      const stage = `import {appendFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
const kind=process.argv[2]
appendFileSync(${JSON.stringify(pids)},kind+' '+process.pid+'\\n')
if(kind==='prepare') process.exit(0)
if(kind==='command') spawn(process.execPath,[${JSON.stringify(join(directory, 'stage.mjs'))},'descendant'],{stdio:'ignore'})
if(kind==='serve')createServer((request,response)=>response.end()).listen(Number(process.argv[5]),'127.0.0.1',()=>console.log('Serving HTTP on 127.0.0.1 port '+process.argv[5]+' (http://localhost:'+process.argv[5]+'/) ...'))
if(kind!=='serve') process.on('SIGTERM',()=>{})
setInterval(()=>{},1000)
`
      const stageFile = join(directory, 'stage.mjs')
      writeFileSync(stageFile, stage)
      const loader = join(directory, 'loader.mjs')
      writeFileSync(
        loader,
        `import {registerHooks} from 'node:module'
registerHooks({load(url,context,next){if(url.endsWith('/bin.ts') && ['serve','prepare'].includes(process.argv[2]))return {format:'module',shortCircuit:true,source:${JSON.stringify(`await import(${JSON.stringify(stageFile)})`)}};return next(url,context)}})
`,
      )
      writeFileSync(
        join(bin, 'adb'),
        `#!${process.execPath}
const fs=require('node:fs')
if(process.argv.slice(2).join(' ')==='devices'){console.log('List of devices attached\\nemulator-5554\\tdevice');process.exit(0)}
if(process.argv.slice(2).join(' ')==='-s emulator-5554 emu avd name'){console.log('thumbjar');process.exit(0)}
if(process.argv.slice(2).join(' ')==='logcat -v time') {fs.appendFileSync(${JSON.stringify(pids)},'logcat '+process.pid+' '+process.ppid+'\\n');setInterval(()=>{},1000)}
`,
      )
      chmodSync(join(bin, 'adb'), 0o755)
      writeFileSync(join(directory, 'index.html'), '')
      const bootstrap = join(directory, 'run.mjs')
      const binary = fileURLToPath(new URL('../bin.ts', import.meta.url))
      writeFileSync(
        bootstrap,
        `process.argv=[process.argv[0],${JSON.stringify(binary)},'run','--device','android','--keyboard','en-US','--page','index.html','--port',${JSON.stringify(freePort())},'--',process.execPath,${JSON.stringify(stageFile)},'command'];await import(${JSON.stringify(binary)})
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
            // An SDK without tools, so the run finds the fake adb on PATH, not a real SDK's.
            ANDROID_HOME: directory,
            NODE_PATH: '',
            THUMBJAR_KEYBOARD: undefined,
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
            ['serve', 'command', 'descendant', 'logcat'].every((name) =>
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
        {timeout: remaining(orphanStagesBound)},
      )
      const stagePids = started
        .filter(
          ([name]) =>
            name === 'command' || name === 'descendant' || name === 'serve',
        )
        .map(([, pid]) => Number(pid))
      await vi.waitFor(
        () => expect(stagePids.filter((pid) => processAlive(pid))).toEqual([]),
        {timeout: remaining(orphanStagesBound)},
      )
      // The recorder outlives the kill, since nothing is left to signal it, and its own deadline is what
      // ends it: the whole run's, which it was started with, so it records for as long as a command may run.
      const recorder = started.find(([name]) => name === 'logcat')!
      expect(processAlive(Number(recorder[2]))).toEqual(true)
      const argv = readFileSync(`/proc/${recorder[2]}/cmdline`, 'utf8').split(
        '\0',
      )
      expect({
        worker: argv[1]?.endsWith('/run/logcat.ts'),
        seconds: argv[2],
      }).toEqual({worker: true, seconds: String(logcatBound)})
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
  test('prepares the keyboard it is given, serves the page it is given and runs the command after `--`', async () => {
    expect([
      await controlledRun({
        keyboard: 'ja-JP',
        prep: 0,
        tests: 0,
        getState: 'device',
      }),
      await controlledRun({
        keyboard: 'en-US',
        command: ['node', 'types.mjs'],
        prep: 0,
        tests: 0,
        getState: 'device',
      }),
    ]).toEqual([
      {
        status: 0,
        calls: [
          'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'command vitest run tests/en.test.ts',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: [
          'http server',
          'command start, vitest run tests/en.test.ts',
          'tests rc=0',
        ],
        timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
      },
      {
        status: 0,
        calls: [
          'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'command node types.mjs',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: ['http server', 'command start, node types.mjs', 'tests rc=0'],
        timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
      },
    ])
  })

  test('passes the layout it is given on to the preparation', async () => {
    const result = await controlledRun({
      keyboard: 'ru-RU',
      layout: 'ЙЦУКЕН',
      prep: 0,
      tests: 0,
      getState: 'device',
    })
    expect(result.calls[0]).toEqual(
      'pnpm exec thumbjar prepare --keyboard ru-RU --layout ЙЦУКЕН --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
    )
  })

  test('uses the given port in the page URL, the serve command, and the child environment', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      port: '9000',
    })
    expect(result.calls[0]).toEqual(
      'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:9000/index.html --out-dir out --booted BOOTED',
    )
  })

  test("serves the page's own directory and opens the page in it", async () => {
    const result = await controlledRun({
      page: 'dist/app/my page#1.html',
      served: true,
      prep: 0,
      tests: 0,
      getState: 'device',
    })
    expect({
      status: result.status,
      served: result.served,
      serverStopped: result.serverStopped,
      prep: result.calls[0],
    }).toEqual({
      status: 0,
      served: 'dist/app',
      serverStopped: true,
      prep: 'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/my%20page%231.html --out-dir out --booted BOOTED',
    })
  })

  test('starts the command with THUMBJAR_SESSION naming the session it wrote, and exits with the command’s own status', () => {
    expect([
      thumbjarRunOnFakeDevice({prep: 0, tests: 0, getState: 'device'}),
      thumbjarRunOnFakeDevice({prep: 0, tests: 3, getState: 'device'}),
    ]).toEqual([
      {
        status: 0,
        calls: [
          'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED --reused',
          'command THUMBJAR_SESSION=thumbjar-session.json',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: [
          'device: reusing the running thumbjar emulator emulator-5554',
          'http server',
          'command start, /bin/bash <dir>/bin/commands.sh command',
          'tests rc=0',
        ],
        timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
      },
      {
        // The command's own status reaches the caller, and a failure on a reachable device is not retried.
        status: 3,
        calls: [
          'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED --reused',
          'command THUMBJAR_SESSION=thumbjar-session.json',
          'adb get-state',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: [
          'device: reusing the running thumbjar emulator emulator-5554',
          'http server',
          'command start, /bin/bash <dir>/bin/commands.sh command',
          'tests rc=3',
          'device check: device',
        ],
        timing: ['BOOTED', 'CHECKED device', 'DONE'],
      },
    ])
  }, 120_000)

  test('runs a command that calls nothing on the device, and reports its calls alone', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      command: ['node', 'types.mjs'],
      reported: true,
      records: {
        calls: [
          {
            version: 1,
            started: 1700000000000,
            ended: 1700000023400,
            platform: 'android',
            keyboard: 'en-US',
            id: 'call-1',
            name: 'types kyou',
            outcome: 'passed',
            state: 'completed',
            artifacts: [],
          },
        ],
      },
    })
    expect({
      status: result.status,
      verdict: result.verdict,
    }).toEqual({
      status: 0,
      verdict: {
        version: 1,
        thumbjar: packageJson.version,
        counts: {
          'passed': 1,
          'failed': 0,
          'expected failure': 0,
          'inconclusive': 0,
          'device offline': 0,
          'driver fault': 0,
        },
        tests: [
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'types kyou',
            outcome: 'passed',
            artifacts: [],
          },
        ],
      },
    })
  })

  test('reads `adb get-state` once the failed command ended, and leaves a reachable device unmarked', async () => {
    expect(
      await controlledRun({
        prep: 0,
        tests: 1,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
        'command vitest run tests/en.test.ts',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        'command start, vitest run tests/en.test.ts',
        'tests rc=1',
        'device check: device',
      ],
      timing: ['BOOTED', 'CHECKED device', 'DONE'],
    })
  })

  test('marks the device lost when adb has none once the failed command ended', async () => {
    expect(
      await controlledRun({
        prep: 0,
        tests: 1,
        getState: 'none',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
        'command vitest run tests/en.test.ts',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'http server',
        'command start, vitest run tests/en.test.ts',
        'tests rc=1',
        'device check: lost',
      ],
      timing: ['BOOTED', 'CHECKED lost', 'DONE'],
    })
  })

  test('says it could not start a command that is not there, and completes the failed-stage diagnostics', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      command: [join('nowhere', 'not-a-command')],
      realCommand: true,
    })
    expect({
      status: result.status,
      phases: result.phases,
      timing: result.timing,
      reason: result.commandReason,
      diagnostics: result.diagnostics,
    }).toEqual({
      status: 127,
      phases: [
        'http server',
        `command start, ${join('nowhere', 'not-a-command')}`,
        'tests rc=127',
        'device check: device',
      ],
      timing: ['BOOTED', 'CHECKED device', 'DONE'],
      reason: `spawn ${join('nowhere', 'not-a-command')} ENOENT`,
      diagnostics: true,
    })
  })

  test('empties out before it writes anything, so it holds this run’s files only', () => {
    expect(
      thumbjarRunOnFakeDevice({
        earlierFiles: [
          'en-stale-fail.xml',
          'en-stale-fail.jpg',
          'verdict.json',
          'nested/old.txt',
        ],
        prep: 0,
        tests: 0,
        getState: 'device',
      }),
    ).toEqual({
      status: 0,
      earlier: [],
      calls: [
        'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED --reused',
        'command THUMBJAR_SESSION=thumbjar-session.json',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'device: reusing the running thumbjar emulator emulator-5554',
        'http server',
        'command start, /bin/bash <dir>/bin/commands.sh command',
        'tests rc=0',
      ],
      timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
    })
  }, 60_000)

  test.each([
    [
      'the directory it is in',
      () => ({
        link: '.',
        sentinels: ['dist/index.html', 'package.json'],
      }),
    ],
    [
      'a directory outside the project',
      () => {
        const elsewhere = keptDirectory()
        return {
          link: elsewhere,
          sentinels: [
            join(elsewhere, 'valuable.txt'),
            join(elsewhere, 'kept/valuable.txt'),
          ],
        }
      },
    ],
  ])(
    'leaves out as it is when it is a symlink to %s, so it deletes nothing through the link',
    (_target, make) => {
      const {link, sentinels} = make()
      const result = thumbjarRunOnFakeDevice({
        outLink: link,
        sentinels,
        prep: 0,
        tests: 0,
        getState: 'device',
      })
      expect({
        status: result.status,
        sentinels: result.sentinels,
        phases: result.phases,
        timing: result.timing,
      }).toEqual({
        status: 0,
        sentinels,
        phases: [
          "out is a symlink, so only this run's records go: verdict.json, calls.jsonl, tests.jsonl",
          'device: reusing the running thumbjar emulator emulator-5554',
          'http server',
          'command start, /bin/bash <dir>/bin/commands.sh command',
          'tests rc=0',
        ],
        timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
      })
    },
    60_000,
  )

  test('removes a symlink in out as a link, leaving what it points at', () => {
    const elsewhere = keptDirectory()
    const result = thumbjarRunOnFakeDevice({
      earlierLinks: {
        'en-stale-fail.xml': join(elsewhere, 'valuable.txt'),
        'nested': join(elsewhere, 'kept'),
      },
      sentinels: [
        join(elsewhere, 'valuable.txt'),
        join(elsewhere, 'kept'),
        join(elsewhere, 'kept/valuable.txt'),
      ],
      prep: 0,
      tests: 0,
      getState: 'device',
    })
    expect({
      status: result.status,
      links: result.links,
      sentinels: result.sentinels,
    }).toEqual({
      status: 0,
      links: [],
      sentinels: [
        join(elsewhere, 'valuable.txt'),
        join(elsewhere, 'kept'),
        join(elsewhere, 'kept/valuable.txt'),
      ],
    })
  }, 60_000)

  test('stops the page server after a failed prep', async () => {
    const result = await controlledRun({
      served: true,
      prep: 1,
      tests: 0,
      getState: 'device',
    })
    expect({
      status: result.status,
      served: result.served,
      serverStopped: result.serverStopped,
    }).toEqual({status: 1, served: 'dist', serverStopped: true})
  })

  test('reads `adb get-state` once a failed prep ended, and runs no command', async () => {
    expect([
      await controlledRun({
        keyboard: 'ja-JP',
        prep: 1,
        tests: 0,
        getState: 'device',
      }),
      await controlledRun({
        keyboard: 'ja-JP',
        prep: 1,
        tests: 0,
        getState: 'none',
      }),
    ]).toEqual([
      {
        status: 1,
        calls: [
          'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'adb get-state',
        ],
        phases: ['http server', 'device check: device'],
        timing: ['BOOTED', 'CHECKED device'],
      },
      {
        status: 1,
        calls: [
          'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'adb get-state',
        ],
        phases: ['http server', 'device check: lost'],
        timing: ['BOOTED', 'CHECKED lost'],
      },
    ])
  })
})

describe('thumbjar run with a page its server does not answer', () => {
  /** The files a run left in out, which the page check stops before any session is written. */
  const left = (files: Record<string, string> | undefined) =>
    Object.keys(files ?? {})

  test('fails on Android before the prep and the command, naming the page, and writes no session', async () => {
    const device = fakeDevice()
    const result = await controlledRun({
      page: 'dist/missing.html',
      prep: 0,
      tests: 0,
      getState: 'device',
      device,
      prepFiles: true,
      raw: true,
    })
    expect(result.rawPhases).toContain(
      `PREP FAILED: no test page at http://localhost:${result.port}/missing.html, see http.log`,
    )
    expect({
      status: result.status,
      calls: result.calls,
      events: result.events,
      phases: result.phases,
      timing: result.timing,
      files: left(result.files),
    }).toEqual({
      status: 1,
      calls: [],
      events: ['close'],
      phases: [
        'http server',
        'PREP FAILED: no test page at http://localhost:8765/missing.html, see http.log',
      ],
      timing: ['CHECKED skipped'],
      files: ['http.log', 'phases.log', 'timing.txt'],
    })
  })

  test('fails on iOS before the prep and the command, naming the page, and writes no session', async () => {
    const backend = fakeIosBackend()
    const result = await controlledRun({
      page: 'dist/missing.html',
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeSimulator(),
      iosBackend: backend,
      prepFiles: true,
      raw: true,
    })
    expect(result.rawPhases).toContain(
      `PREP FAILED: no test page at http://localhost:${result.port}/missing.html, see http.log`,
    )
    expect({
      status: result.status,
      stages: backend.stages,
      calls: result.calls,
      phases: result.phases,
      files: left(result.files),
    }).toEqual({
      status: 1,
      stages: ['choose en-US'],
      calls: [],
      phases: [
        'http server',
        'PREP FAILED: no test page at http://localhost:8765/missing.html, see http.log',
      ],
      files: ['http.log', 'phases.log', 'timing.txt'],
    })
  })

  test('starts the command once the page answers, on Android and on iOS', async () => {
    const backend = fakeIosBackend()
    const results = [
      await controlledRun({
        prep: 0,
        tests: 0,
        getState: 'device',
        device: fakeDevice(),
      }),
      await controlledRun({
        prep: 0,
        tests: 0,
        getState: 'device',
        device: fakeSimulator(),
        iosBackend: backend,
      }),
    ]
    expect(
      results.map((result) => ({
        status: result.status,
        command: result.calls.filter((call) => call.startsWith('command')),
      })),
    ).toEqual([
      {status: 0, command: ['command vitest run tests/en.test.ts']},
      {
        status: 0,
        command: [
          'command vitest run tests/en.test.ts THUMBJAR_IOS_UDID=SIM-1 THUMBJAR_IOS_VERSION=26.2',
        ],
      },
    ])
  })
})

describe('thumbjar run on a CI runner, booting the SDK emulator', () => {
  test('boots the emulator, prepares it for the keyboard it was given, runs the command and closes it', () => {
    expect([
      thumbjarRunOnFakeDevice({
        keyboard: 'ja-JP',
        boots: true,
        prep: 0,
        tests: 0,
        getState: 'device',
      }),
      thumbjarRunOnFakeDevice({
        boots: true,
        prep: 0,
        tests: 1,
        getState: 'device',
      }),
    ]).toEqual([
      {
        status: 0,
        calls: [
          'emulator -avd thumbjar -port 5554 -no-snapshot -noaudio -no-boot-anim -no-window -gpu swiftshader_indirect',
          'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'command THUMBJAR_SESSION=thumbjar-session.json',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: [
          'http server',
          'device: booting the thumbjar emulator, its output in <dir>/out/emulator.log',
          'device: emulator-5554 booted in 0s',
          'command start, /bin/bash <dir>/bin/commands.sh command',
          'tests rc=0',
          'device: closed the thumbjar emulator emulator-5554 (pid PID) with SIGTERM',
        ],
        timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
      },
      {
        // A command that failed on a reachable device is not retried.
        status: 1,
        calls: [
          'emulator -avd thumbjar -port 5554 -no-snapshot -noaudio -no-boot-anim -no-window -gpu swiftshader_indirect',
          'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'command THUMBJAR_SESSION=thumbjar-session.json',
          'adb get-state',
          'adb logcat -d -b crash',
          'adb shell dumpsys activity exit-info com.android.chrome',
          'adb exec-out screencap -p',
        ],
        phases: [
          'http server',
          'device: booting the thumbjar emulator, its output in <dir>/out/emulator.log',
          'device: emulator-5554 booted in 0s',
          'command start, /bin/bash <dir>/bin/commands.sh command',
          'tests rc=1',
          'device check: device',
          'device: closed the thumbjar emulator emulator-5554 (pid PID) with SIGTERM',
        ],
        timing: ['BOOTED', 'CHECKED device', 'DONE'],
      },
    ])
  }, 120_000)

  test('starts the run from an empty out', () => {
    const result = thumbjarRunOnFakeDevice({
      boots: true,
      earlierFiles: ['en-stale-fail.xml', 'verdict.json', 'nested/old.txt'],
      prep: 0,
      tests: 0,
      getState: 'device',
    })
    expect({status: result.status, earlier: result.earlier}).toEqual({
      status: 0,
      earlier: [],
    })
  }, 120_000)

  test("retries once on a fresh emulator in the same command when Gboard's dictionary never loaded, both runs writing to out under the working directory", () => {
    const result = thumbjarRunOnFakeDevice({
      keyboard: 'ja-JP',
      boots: true,
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
    })
    expect(result).toEqual({
      status: 1,
      calls: [
        'emulator -avd thumbjar -port 5554 -no-snapshot -noaudio -no-boot-anim -no-window -gpu swiftshader_indirect',
        'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
        'adb get-state',
        'emulator -avd thumbjar -port 5554 -no-snapshot -noaudio -no-boot-anim -no-window -gpu swiftshader_indirect',
        'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
        'adb get-state',
      ],
      phases: [
        'http server',
        'device: booting the thumbjar emulator, its output in <dir>/out/emulator.log',
        'device: emulator-5554 booted in 0s',
        `PREP FAILED: ${NEVER_LOADED}`,
        'device check: device',
        'device: closed the thumbjar emulator emulator-5554 (pid PID) with SIGTERM',
        "DICTIONARY_RETRY: Gboard's Japanese dictionary never loaded, retrying once on a fresh emulator",
        "first run's files moved to <dir>/out/attempt-1",
        'http server',
        'device: booting the thumbjar emulator, its output in <dir>/out/emulator.log',
        'device: emulator-5554 booted in 0s',
        `PREP FAILED: ${NEVER_LOADED}`,
        'device check: device',
        'device: closed the thumbjar emulator emulator-5554 (pid PID) with SIGTERM',
      ],
      timing: [
        'BOOTED',
        `PREP FAILED: ${NEVER_LOADED}`,
        'PREP DICTIONARY_NOT_LOADED',
        'CHECKED device',
        'RETRY',
        'BOOTED',
        `PREP FAILED: ${NEVER_LOADED}`,
        'PREP DICTIONARY_NOT_LOADED',
        'CHECKED device',
      ],
    })
  }, 120_000)

  test('rejects the flags the released run took, setup --api, and the ci android and fetch-u2-jar commands that are gone', () => {
    const directory = realpathSync(
      mkdtempSync(join(tmpdir(), 'thumbjar-flags-')),
    )
    try {
      deviceTree(directory)
      const thumbjar = (...args: string[]) => {
        const result = childProcesses.spawnSync(
          process.execPath,
          [fileURLToPath(new URL('../bin.ts', import.meta.url)), ...args],
          // A flag taken for a run's would start the run, so the bound ends it.
          {
            cwd: directory,
            encoding: 'utf8',
            timeout: 20_000,
            killSignal: 'SIGKILL',
          },
        )
        return {
          status: result.status,
          unknown: /Unknown option '([^']+)'/.exec(result.stderr)?.[1],
          usage: result.stderr.startsWith('Usage:'),
        }
      }
      const run = ['run', '--device', 'android', '--keyboard', 'en-US']
      const file = 'tests/en.test.ts'
      expect({
        results: [
          thumbjar(...run, '--page-dir', 'dist', '--', 'vitest', 'run', file),
          thumbjar(
            ...run,
            '--page',
            'dist/index.html',
            '--config',
            'vitest.config.ts',
            '--',
            'vitest',
            'run',
            file,
          ),
          thumbjar(
            ...run,
            '--page',
            'dist/index.html',
            '--project',
            'en-US',
            '--',
            'vitest',
            'run',
            file,
          ),
          thumbjar(
            ...run,
            '--page',
            'dist/index.html',
            '--out-dir',
            'out',
            '--',
            'vitest',
            'run',
            file,
          ),
          thumbjar('ci', 'android', 'run', file),
          thumbjar('ci', 'android', 'retry'),
          thumbjar('ci', 'android', 'sdk-cache-key', '--api', '36'),
          thumbjar('ci', 'android', 'check-emulator'),
          thumbjar('fetch-u2-jar'),
          thumbjar('setup', '--api', '33'),
        ],
        // Rejected before any run began.
        wrote: existsSync(join(directory, 'out')),
      }).toEqual({
        results: [
          {status: 1, unknown: '--page-dir', usage: false},
          {status: 1, unknown: '--config', usage: false},
          {status: 1, unknown: '--project', usage: false},
          {status: 1, unknown: '--out-dir', usage: false},
          {status: 2, unknown: undefined, usage: true},
          {status: 2, unknown: undefined, usage: true},
          {status: 2, unknown: undefined, usage: true},
          {status: 2, unknown: undefined, usage: true},
          {status: 2, unknown: undefined, usage: true},
          {status: 1, unknown: '--api', usage: false},
        ],
        wrote: false,
      })
    } finally {
      rmSync(directory, {recursive: true, force: true})
    }
  }, 60_000)

  test.for(['--help', '-h'])(
    '%s prints the usage on stdout and exits 0',
    {timeout: 30_000},
    (flag) => {
      const result = childProcesses.spawnSync(
        process.execPath,
        [fileURLToPath(new URL('../bin.ts', import.meta.url)), flag],
        {encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL'},
      )
      expect({
        status: result.status,
        usage: result.stdout.startsWith('Usage:'),
        stderr: result.stderr,
      }).toEqual({status: 0, usage: true, stderr: ''})
    },
  )
})

describe('thumbjar run after a prep that named its failure', () => {
  test("records the prep's reason for the job summary before the device check, and runs no command", async () => {
    expect(
      await controlledRun({
        keyboard: 'ja-JP',
        prep: 1,
        prepFailure: 'japanese dictionary check, see ja-dictionary.log',
        tests: 0,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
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

  test("marks a prep that exited 3, Gboard's Japanese dictionary never loaded, after its reason and before the device check, and runs no command", async () => {
    expect(
      await controlledRun({
        keyboard: 'ja-JP',
        prep: 3,
        prepFailure: NEVER_LOADED,
        tests: 0,
        getState: 'device',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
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
        keyboard: 'ja-JP',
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
        'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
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
        stopAt: 'command',
        getState: 'device',
      }),
    ).toEqual({
      calls: [
        'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
        'command vitest run tests/en.test.ts',
      ],
      timing: ['BOOTED'],
    })
  })

  test('stops the script with the `thumbjar` process when only that process is stopped, so no device check follows', async () => {
    expect(
      await interruptOnDevice({
        stopAt: 'command',
        getState: 'device',
      }),
    ).toEqual({
      calls: [
        'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
        'command vitest run tests/en.test.ts',
      ],
      timing: ['BOOTED'],
    })
  })

  test('keeps the verdict of a device check the step stopped while it logged it', async () => {
    expect([
      await interruptOnDevice({
        stopAt: 'device check log',
        getState: 'device',
      }),
      await interruptOnDevice({
        stopAt: 'device check log',
        getState: 'none',
      }),
    ]).toEqual([
      {
        calls: [
          'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'command vitest run tests/en.test.ts',
          'adb get-state',
        ],
        timing: ['BOOTED', 'CHECKED device'],
      },
      {
        calls: [
          'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED',
          'command vitest run tests/en.test.ts',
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
      thumbjarRunOnFakeDevice({
        prep: 0,
        tests: 1,
        getState: 'stalled',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED --reused',
        'command THUMBJAR_SESSION=thumbjar-session.json',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'device: reusing the running thumbjar emulator emulator-5554',
        'http server',
        'command start, /bin/bash <dir>/bin/commands.sh command',
        'tests rc=1',
        'device check: unchecked',
      ],
      timing: ['BOOTED', 'DONE'],
    })
  }, 30_000)

  test('records no `CHECKED` when `adb get-state` hangs past the check’s limit', () => {
    expect(
      thumbjarRunOnFakeDevice({
        prep: 0,
        tests: 1,
        getState: 'hung',
      }),
    ).toEqual({
      status: 1,
      calls: [
        'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED --reused',
        'command THUMBJAR_SESSION=thumbjar-session.json',
        'adb get-state',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      phases: [
        'device: reusing the running thumbjar emulator emulator-5554',
        'http server',
        'command start, /bin/bash <dir>/bin/commands.sh command',
        'tests rc=1',
        'device check: unchecked',
      ],
      timing: ['BOOTED', 'DONE'],
    })
  }, 30_000)
})

describe('thumbjar run on the device it chooses', () => {
  const PREPARE_BOOTED =
    'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted 1700000000'

  test('boots the emulator after reading the config, writes BOOTED and passes --booted at its boot, runs every stage on its serial, and closes it after a pass', async () => {
    const device = fakeDevice()
    expect(
      await controlledRun({
        prep: 0,
        tests: 0,
        getState: 'device',
        device,
      }),
    ).toEqual({
      status: 0,
      calls: [
        PREPARE_BOOTED,
        'command vitest run tests/en.test.ts',
        'adb logcat -d -b crash',
        'adb shell dumpsys activity exit-info com.android.chrome',
        'adb exec-out screencap -p',
      ],
      events: [
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'command ANDROID_SERIAL=emulator-5556',
        'adb logcat ANDROID_SERIAL=emulator-5556',
        'adb shell ANDROID_SERIAL=emulator-5556',
        'adb exec-out ANDROID_SERIAL=emulator-5556',
        'close',
      ],
      phases: [
        'http server',
        'device: emulator-5556 booted in 20s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=0',
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      ],
      timing: ['BOOTED at 1700000000', 'CHECKED skipped', 'DONE'],
    })
  })

  test('leaves PATH as it is when the adb the device was chosen with is the one PATH finds first', async () => {
    const tools = pathTools()
    vi.stubEnv('PATH', tools.path)
    // No SDK, so the adb of the choice and of the config read before it are both the one PATH finds.
    vi.stubEnv('ANDROID_HOME', undefined)
    vi.stubEnv('ANDROID_SDK_ROOT', undefined)
    const device = fakeDevice({adb: join(tools.second, 'adb')})
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      device,
    })
    expect({status: result.status, paths: [...new Set(device.paths)]}).toEqual({
      status: 1,
      paths: [
        'other',
        'prepare',
        'command',
        'adb logcat',
        'adb shell',
        'adb exec-out',
      ].map(
        (stage) =>
          `${stage} adb=${join(tools.second, 'adb')} helper=${join(tools.first, 'helper')} PATH unchanged`,
      ),
    })
  })

  test('gives every stage the adb the device was chosen with, and changes nothing else PATH finds', async () => {
    const tools = pathTools()
    vi.stubEnv('PATH', tools.path)
    vi.stubEnv('ANDROID_HOME', tools.sdk)
    const device = fakeDevice({adb: tools.sdkAdb})
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      device,
    })
    expect({
      status: result.status,
      paths: [...new Set(device.paths)],
      shims: device.shims.filter(existsSync),
    }).toEqual({
      status: 1,
      paths: [
        'other',
        'prepare',
        'command',
        'adb logcat',
        'adb shell',
        'adb exec-out',
      ].map(
        (stage) =>
          `${stage} adb=${tools.sdkAdb} helper=${join(tools.first, 'helper')} PATH after a directory of adb alone`,
      ),
      shims: [],
    })
  })

  test('writes the session file for the prepared device and names it to the test stage in THUMBJAR_SESSION', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      session: true,
    })

    expect({
      status: result.status,
      sessionFile: result.sessionFile,
      session: result.session,
    }).toEqual({
      status: 0,
      sessionFile: 'thumbjar-session.json',
      session: {
        version: 2,
        id: '<id>',
        device: 'android',
        keyboard: 'en-US',
        pageUrl: 'http://localhost:8765/index.html',
        out: '<out>',
        keyMapFile: '<out>/thumbjar-keys.json',
        turnAddress: '<turn>',
        serial: 'emulator-5556',
      },
    })
  })

  test('serves the device turn while the test stage runs, and stops serving it when the stage ends', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      session: true,
    })
    const [host, port] = (result.turnAddress ?? '').split(':')

    expect({
      host,
      port: Number(port) > 0,
      // The run has ended, so nothing is left to hand the device to and nothing answers there.
      servingAfterTheRun: await answers(result.turnAddress),
    }).toEqual({host: '127.0.0.1', port: true, servingAfterTheRun: false})
  })

  test('closes the emulator it booted after a test failure, keeping the test stage status', async () => {
    const device = fakeDevice()
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      device,
    })
    expect({
      status: result.status,
      events: result.events!.at(-1),
      closed: result.phases.at(-1),
    }).toEqual({
      status: 1,
      events: 'close',
      closed: 'device: closed the thumbjar emulator emulator-5556 (pid 42)',
    })
  })

  test('closes the emulator it booted after a failed prep', async () => {
    const device = fakeDevice()
    const result = await controlledRun({
      prep: 1,
      tests: 0,
      getState: 'device',
      device,
    })
    expect({status: result.status, events: result.events}).toEqual({
      status: 1,
      events: ['start', 'prepare ANDROID_SERIAL=emulator-5556', 'close'],
    })
  })

  test('closes the emulator it booted when SIGINT stops the tests', async () => {
    const device = fakeDevice()
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        device,
      },
      {stopAt: 'command', signal: 'SIGINT'},
    )
    expect({
      status: result.status,
      events: result.events,
      closed: result.phases.at(-1),
      timing: result.timing,
    }).toEqual({
      status: 1,
      events: [
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'command ANDROID_SERIAL=emulator-5556',
        'close',
      ],
      closed: 'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      timing: ['BOOTED at 1700000000'],
    })
  }, 15_000)

  test('stops itself at its own deadline, says so, closes the emulator it booted and exits 1', async () => {
    const device = fakeDevice()
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        device,
      },
      {stopAt: 'command', signal: 'none', runSeconds: 2},
    )
    expect({
      status: result.status,
      events: result.events,
      phases: result.phases.slice(-2),
      timing: result.timing,
    }).toEqual({
      status: 1,
      events: [
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'command ANDROID_SERIAL=emulator-5556',
        'close',
      ],
      phases: [
        'RUN TIMED OUT: thumbjar run stopped itself after 2 seconds, its own limit, retry included',
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      ],
      timing: ['BOOTED at 1700000000'],
    })
  }, 15_000)

  test('stops the logcat recorder and its adb at its own deadline, leaving neither running', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'thumbjar-recorder-'))
    const pids = join(directory, 'pids')
    writeFileSync(pids, '')
    onTestFinished(() => {
      for (const line of readFileSync(pids, 'utf8').trim().split('\n')) {
        for (const pid of line.split(' ').filter(Boolean)) {
          try {
            process.kill(Number(pid), 'SIGKILL')
          } catch {}
        }
      }
      rmSync(directory, {recursive: true, force: true})
    })
    // An adb whose `logcat -v time` records its pid and its parent's, the recorder's, and runs until it is stopped.
    writeFileSync(
      join(directory, 'adb'),
      `#!${process.execPath}
if(process.argv.slice(2).join(' ')==='logcat -v time'){require('node:fs').appendFileSync(${JSON.stringify(pids)},process.pid+' '+process.ppid+'\\n');setInterval(()=>{},1000)}
`,
    )
    chmodSync(join(directory, 'adb'), 0o755)
    vi.stubEnv('PATH', `${directory}:${process.env.PATH}`)
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        device: fakeDevice(),
        realRecorder: true,
      },
      // Room for the config read, and for the recorder to start adb while the tests are held.
      {stopAt: 'command', signal: 'none', runSeconds: 12},
    )
    const [adb, parent] = readFileSync(pids, 'utf8')
      .trim()
      .split(' ')
      .map(Number)
    expect({
      status: result.status,
      timedOut: result.phases.some((line) => /^RUN TIMED OUT/.test(line)),
      adbStarted: adb !== undefined && parent === result.recorder,
      alive: [result.recorder!, adb!].filter((pid) => processAlive(pid)),
    }).toEqual({status: 1, timedOut: true, adbStarted: true, alive: []})
  }, 30_000)

  test('signals a recorder that exited early once, as it exits, and never at the stop, when its pid may name another process', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'thumbjar-recorder-'))
    const pids = join(directory, 'pids')
    writeFileSync(pids, '')
    onTestFinished(() => {
      rmSync(directory, {recursive: true, force: true})
    })
    // An adb whose `logcat -v time` records its parent, the recorder, and exits at once, as one that lost the device
    // does, so the recorder exits long before the stages end.
    writeFileSync(
      join(directory, 'adb'),
      `#!${process.execPath}
if(process.argv.slice(2).join(' ')==='logcat -v time'){require('node:fs').appendFileSync(${JSON.stringify(pids)},process.ppid+'\\n')}
`,
    )
    chmodSync(join(directory, 'adb'), 0o755)
    vi.stubEnv('PATH', `${directory}:${process.env.PATH}`)
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        device: fakeDevice(),
        realRecorder: true,
      },
      // Room for the config read, and for the recorder to start adb and exit while the tests are held.
      {stopAt: 'command', signal: 'none', runSeconds: 12},
    )
    expect({
      status: result.status,
      adbStarted: Number(readFileSync(pids, 'utf8').trim()) === result.recorder,
      signals: result.recorderSignals,
    }).toEqual({
      status: 1,
      adbStarted: true,
      // The group cleanup as the recorder exits; nothing once its pid is no longer the recorder's.
      signals: ['SIGKILL before the stop'],
    })
  }, 30_000)

  test('says it timed out, once, when the deadline passes while it closes the emulator after passing tests, and exits 1', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      // The close outlasts the deadline, which passes once the stages have ended.
      device: fakeDevice({closeMs: 9_000}),
      runSeconds: 8,
    })
    expect({
      status: result.status,
      phases: result.phases.slice(-2),
      timedOut: result.phases.filter((line) => /^RUN TIMED OUT/.test(line))
        .length,
    }).toEqual({
      status: 1,
      phases: [
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
        'RUN TIMED OUT: thumbjar run stopped itself after 8 seconds, its own limit, retry included, while it closed the emulator',
      ],
      timedOut: 1,
    })
  }, 30_000)

  test('says the deadline cut the retry short and why the first run failed, naming its failing test', async () => {
    const result = await controlledRun(
      {
        prep: 0,
        tests: 1,
        // adb lost the device after the tests failed, so the run retries once on a fresh emulator.
        getState: 'none',
        testsOutput: {
          stdout:
            '\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[43m en \u001b[49m\u001b[39m android/tests/en.test.ts\u001b[2m > \u001b[22mtypes the word\n\u001b[31m\u001b[1mAssertionError\u001b[22m: expected 1 to deeply equal 2\u001b[39m\n',
        },
        device: fakeDevice(),
        retry: {device: fakeDevice(), prep: 0},
      },
      // Room for both runs' config reads, which collect the file's tests with Vitest.
      {stopAt: 'retry command', signal: 'none', runSeconds: 8},
    )
    expect({
      status: result.status,
      timedOut: result.phases.filter((line) => /^RUN TIMED OUT/.test(line)),
    }).toEqual({
      status: 1,
      timedOut: [
        'RUN TIMED OUT: thumbjar run stopped itself after 8 seconds, its own limit, retry included, and cut the retry short. The first run failed: tests rc=1; FAIL en android/tests/en.test.ts > types the word; see attempt-1/vitest.log',
      ],
    })
  }, 30_000)

  test('names at most the first three Vitest failure headings when the deadline cuts the retry short, each cut to 200 characters', async () => {
    const heading = (name: string) =>
      `\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[43m en \u001b[49m\u001b[39m android/tests/en.test.ts\u001b[2m > \u001b[22m${name}\n\u001b[31mAssertionError\u001b[39m\n`
    const long = `types ${'a very long word '.repeat(20)}`
    const result = await controlledRun(
      {
        prep: 0,
        tests: 1,
        getState: 'none',
        testsOutput: {
          stdout: [
            // Application output that starts with FAIL is not a heading Vitest wrote.
            'FAIL application log message\n',
            heading(long),
            heading('types the word'),
            heading(long),
            heading('types the space'),
            heading('types the period'),
            heading('types the comma'),
          ].join(''),
        },
        device: fakeDevice(),
        retry: {device: fakeDevice(), prep: 0},
      },
      {stopAt: 'retry command', signal: 'none', runSeconds: 8},
    )
    const longHeading = `FAIL en android/tests/en.test.ts > ${long.trim()}`
    expect({
      status: result.status,
      longHeading: longHeading.length > 200,
      timedOut: result.phases.filter((line) => /^RUN TIMED OUT/.test(line)),
    }).toEqual({
      status: 1,
      longHeading: true,
      timedOut: [
        `RUN TIMED OUT: thumbjar run stopped itself after 8 seconds, its own limit, retry included, and cut the retry short. The first run failed: tests rc=1; ${longHeading.slice(0, 199)}…; FAIL en android/tests/en.test.ts > types the word; FAIL en android/tests/en.test.ts > types the space; see attempt-1/vitest.log`,
      ],
    })
  }, 30_000)

  test('says the deadline came before the retry could start, and why the first run failed, when it passes while the first emulator closes', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'none',
      // The close outlasts the deadline, which passes once the first run's stages have ended.
      device: fakeDevice({closeMs: 9_000}),
      retry: {device: fakeDevice(), prep: 0},
      runSeconds: 8,
    })
    expect({
      status: result.status,
      events: result.events,
      phases: result.phases.slice(-2),
    }).toEqual({
      status: 1,
      events: [
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'command ANDROID_SERIAL=emulator-5556',
        'adb logcat ANDROID_SERIAL=emulator-5556',
        'adb shell ANDROID_SERIAL=emulator-5556',
        'adb exec-out ANDROID_SERIAL=emulator-5556',
        'close',
        'retry device:',
      ],
      phases: [
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
        'RUN TIMED OUT: thumbjar run stopped itself after 8 seconds, its own limit, retry included, before the retry could start. The first run failed: tests rc=1; see vitest.log',
      ],
    })
  }, 30_000)

  test('closes the emulator it booted when SIGTERM stops the tests', async () => {
    const device = fakeDevice()
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        device,
      },
      {stopAt: 'command', signal: 'SIGTERM'},
    )
    expect({status: result.status, last: result.events!.at(-1)}).toEqual({
      status: 1,
      last: 'close',
    })
  }, 15_000)

  test.each([[['SIGINT']], [['SIGINT', 'SIGINT']], [['SIGTERM']]] as const)(
    'exits nonzero after passing tests when %j arrives while it closes the emulator it booted, and completes the close',
    async (signals) => {
      const device = fakeDevice({signalsDuringClose: [...signals]})
      const result = await controlledRun({
        prep: 0,
        tests: 0,
        getState: 'device',
        device,
      })
      expect({
        status: result.status,
        last: result.events!.at(-1),
        closed: result.phases.at(-1),
      }).toEqual({
        status: 1,
        last: 'close',
        closed: 'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      })
    },
  )

  test('exits nonzero after passing tests when the emulator it booted survives the close, and says so', async () => {
    const device = fakeDevice({closes: false})
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device,
    })
    expect({status: result.status, last: result.phases.at(-1)}).toEqual({
      status: 1,
      last: 'DEVICE NOT CLOSED: the thumbjar emulator emulator-5556 (pid 42) is still running',
    })
  })

  test('reuses a running emulator, writing BOOTED at the start as before, tells the prep it reused it, and leaves it running', async () => {
    const device = fakeDevice({boots: false})
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device,
    })
    expect({
      status: result.status,
      prep: result.calls[0],
      events: result.events,
      phases: result.phases,
      timing: result.timing,
    }).toEqual({
      status: 0,
      prep: 'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted BOOTED --reused',
      events: [
        'start',
        'prepare ANDROID_SERIAL=emulator-5554',
        'command ANDROID_SERIAL=emulator-5554',
        'adb logcat ANDROID_SERIAL=emulator-5554',
        'adb shell ANDROID_SERIAL=emulator-5554',
        'adb exec-out ANDROID_SERIAL=emulator-5554',
        'close',
      ],
      phases: [
        'device: reusing the running thumbjar emulator emulator-5554',
        'http server',
        'command start, vitest run tests/en.test.ts',
        'tests rc=0',
      ],
      timing: ['BOOTED', 'CHECKED skipped', 'DONE'],
    })
  })

  test('fails before any device work, naming what is missing, when there is nothing to run on', async () => {
    const missing = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice({startError: 'there is no thumbjar AVD to boot'}),
    })
    const serial = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      served: true,
      url: 'http://localhost:PORT/',
      pageServer: 'exit 3',
      device: fakeDevice({
        boots: false,
        error: 'ANDROID_SERIAL is foo, but `adb devices` does not list it',
      }),
    })
    expect([missing, serial]).toEqual([
      {
        status: 1,
        calls: [],
        events: ['start', 'close'],
        phases: [
          'http server',
          'PREP FAILED: there is no thumbjar AVD to boot',
        ],
        timing: ['CHECKED skipped'],
      },
      {
        status: 1,
        calls: [],
        events: ['close'],
        served: undefined,
        serverStopped: undefined,
        phases: [
          'device: reusing the running thumbjar emulator emulator-5554',
          'PREP FAILED: ANDROID_SERIAL is foo, but `adb devices` does not list it',
        ],
        timing: ['BOOTED', 'CHECKED skipped'],
      },
    ])
  })
})

describe('thumbjar run on an iOS device project', () => {
  test('runs the shared stages on the iOS backend, gives the test stage the simulator and collects the iOS diagnostics', async () => {
    const backend = fakeIosBackend()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeSimulator(),
      iosBackend: backend,
    })
    expect({
      status: result.status,
      stages: backend.stages,
      calls: result.calls,
      phases: result.phases,
      timing: result.timing,
    }).toEqual({
      status: 0,
      // No `thumbjar prepare`, no logcat recorder and no adb diagnostics: those are Android's.
      stages: [
        'choose en-US',
        'prepare en-US http://localhost:8765/index.html',
        'diagnostics tests=0',
      ],
      calls: [
        'command vitest run tests/en.test.ts THUMBJAR_IOS_UDID=SIM-1 THUMBJAR_IOS_VERSION=26.2',
      ],
      phases: [
        'http server',
        'device: SIM-1 booted in 60s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=0',
        'device: closed the simulator SIM-1',
      ],
      timing: ['BOOTED at 1700000000', 'CHECKED skipped', 'DONE'],
    })
  })

  test('checks the simulator after a failed test stage and retries once when no session opened', async () => {
    const backend = fakeIosBackend({check: 'device', noSession: true})
    const retry = fakeIosBackend({check: 'device'})
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      device: fakeSimulator(),
      iosBackend: backend,
      retry: {device: fakeSimulator(), prep: 0, iosBackend: retry},
    })
    expect({
      status: result.status,
      phases: result.phases,
      timing: result.timing,
    }).toEqual({
      status: 1,
      phases: [
        'http server',
        'device: SIM-1 booted in 60s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=1',
        'device check: device',
        'device: closed the simulator SIM-1',
        'NO_SESSION_RETRY: no Safari session opened on the simulator, retrying once on a freshly booted simulator',
        "first run's files moved to <dir>/out/attempt-1",
        'http server',
        'device: SIM-1 booted in 60s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=1',
        'device check: device',
        'device: closed the simulator SIM-1',
      ],
      timing: [
        'BOOTED at 1700000000',
        'CHECKED device',
        'PREP NO_SESSION',
        'DONE',
        'RETRY',
        'BOOTED at 1700000000',
        'CHECKED device',
        'DONE',
      ],
    })
  })

  test('writes the tablet form in the iOS session', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeSimulator(),
      iosBackend: fakeIosBackend(),
      session: true,
      form: 'tablet',
    })
    expect(result.session).toHaveProperty('form', 'tablet')
  })

  test('writes the session file naming the simulator and the Appium the tests drive Safari through', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeSimulator(),
      iosBackend: fakeIosBackend({wdaPath: '/runner.app'}),
      session: true,
    })

    expect({
      sessionFile: result.sessionFile,
      session: result.session,
    }).toEqual({
      sessionFile: 'thumbjar-session.json',
      session: {
        version: 2,
        id: '<id>',
        device: 'ios',
        form: 'phone',
        keyboard: 'en-US',
        pageUrl: 'http://localhost:8765/index.html',
        out: '<out>',
        keyMapFile: '<out>/thumbjar-keys.json',
        turnAddress: '<turn>',
        udid: 'SIM-1',
        iosVersion: '26.2',
        wdaPath: '/runner.app',
        appiumUrl: 'http://127.0.0.1:4723',
      },
    })
  })

  test('never retries a test failure on a simulator the check found reachable', async () => {
    const backend = fakeIosBackend({check: 'device'})
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      device: fakeSimulator(),
      iosBackend: backend,
    })
    expect({status: result.status, timing: result.timing}).toEqual({
      status: 1,
      timing: ['BOOTED at 1700000000', 'CHECKED device', 'DONE'],
    })
  })

  test('fails before the tests when the iOS preparation fails, and checks the simulator', async () => {
    const backend = fakeIosBackend({
      prepareFailure:
        'PREP FAILED: nothing answers http://127.0.0.1:4723/status',
      check: 'device',
    })
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeSimulator(),
      iosBackend: backend,
    })
    expect({
      status: result.status,
      calls: result.calls,
      phases: result.phases,
      timing: result.timing,
    }).toEqual({
      status: 1,
      calls: [],
      phases: [
        'http server',
        'device: SIM-1 booted in 60s',
        'PREP FAILED: nothing answers http://127.0.0.1:4723/status',
        'device check: device',
        'device: closed the simulator SIM-1',
      ],
      timing: [
        'BOOTED at 1700000000',
        'PREP FAILED: nothing answers http://127.0.0.1:4723/status',
        'CHECKED device',
      ],
    })
  })
})

/** A device as the iOS backend gives it: one this run booted, which names its simulator to the later stages. */
function fakeSimulator() {
  return fakeDevice({
    env: {THUMBJAR_IOS_UDID: 'SIM-1', THUMBJAR_IOS_VERSION: '26.2'},
    name: {
      booted: 'device: SIM-1 booted in 60s',
      closed: 'device: closed the simulator SIM-1',
    },
  })
}

/**
 * The iOS backend's own stages, recorded instead of run: the real ones are in src/run/ios, and this shows what the
 * run asks of them and what it does with their answers.
 */
function fakeIosBackend(
  options: {
    wdaPath?: string
    prepareFailure?: string
    /** What the prepared simulator runs, as the real stage reads it. */
    ranOn?: RanOn
    /** The device check's verdict, which it writes to `timing.txt` as the real one does. */
    check?: 'device' | 'lost'
    /** The diagnostics find a failed test stage in which no test opened a session. */
    noSession?: boolean
  } = {},
) {
  const stages: string[] = []
  return {
    stages,
    backend: {
      choose: (settings: Parameters<Backend['choose']>[0]) => {
        stages.push(`choose ${settings.keyboard}`)
        return Promise.resolve(undefined)
      },
      prepare: async (context: StageContext) => {
        if (options.wdaPath) {
          context.env.THUMBJAR_IOS_WDA_PATH = options.wdaPath
        }
        stages.push(`prepare ${context.keyboard} ${context.pageUrl}`)
        if (options.prepareFailure === undefined) {
          return options.ranOn === undefined
            ? {status: 0}
            : {status: 0, ranOn: options.ranOn}
        }
        await context.log(options.prepareFailure)
        return {
          status: 1,
          failure: options.prepareFailure,
          timing: [options.prepareFailure],
        }
      },
      check: (context: StageContext) => {
        stages.push('check')
        const verdict = options.check ?? 'device'
        context.timing(`CHECKED ${verdict} at 1700000000`)
        return Promise.resolve({text: verdict, ok: verdict === 'device'})
      },
      diagnostics: (
        context: StageContext,
        _signal: AbortSignal,
        tests: number,
      ) => {
        stages.push(`diagnostics tests=${tests}`)
        if (tests !== 0 && options.noSession) {
          context.timing('PREP NO_SESSION')
        }
        return Promise.resolve()
      },
      retryAfter: iosRetryAfter,
    },
  }
}

describe('the verdict and the job summary thumbjar run builds from the records', () => {
  /** One line of `calls.jsonl`, as a worker of the command writes it. */
  const call = (fields: Record<string, unknown>) => ({
    version: 1,
    started: 1700000000000,
    ended: 1700000023400,
    platform: 'android',
    keyboard: 'en-US',
    artifacts: [],
    ...fields,
  })

  /** One line of `tests.jsonl`, as a runner's adapter writes it. */
  const endedTest = (fields: Record<string, unknown>) => ({
    version: 1,
    project: 'en-US',
    platform: 'android',
    file: 'tests/en.test.ts',
    root: 'android/',
    duration: 23_400,
    calls: [],
    ...fields,
  })

  test('lists the tests of a command whose adapter wrote them, with each outcome from its last call', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      reported: true,
      records: {
        calls: [
          call({
            id: 'passed-1',
            name: 'Scenario: Passed',
            directory: 'en-US/passed/1',
            outcome: 'passed',
            state: 'complete',
            taps: [{keys: ['Enter'], events: []}],
            artifacts: ['en-US/passed/1/passed.json'],
          }),
          call({
            id: 'offline-1',
            name: 'Scenario: Device offline',
            directory: 'en-US/device-offline/1',
            outcome: 'driver fault',
            state: 'device-offline',
            reason: 'adb lost the device, so it was not retried',
            artifacts: ['en-US/device-offline/1/device-offline-fail.xml'],
          }),
        ],
        tests: [
          endedTest({
            name: 'Scenario: Passed',
            state: 'passed',
            calls: ['passed-1'],
          }),
          endedTest({
            name: 'Scenario: Device offline',
            state: 'failed',
            errorMessage: 'the call threw',
            calls: ['offline-1'],
          }),
          // A test that never ran: Vitest skipped it. It has no outcome, as it always has had none.
          endedTest({name: 'Scenario: Skipped', state: 'not run'}),
        ],
      },
    })

    expect({verdict: result.verdict, summary: result.summary}).toEqual({
      verdict: {
        version: 1,
        thumbjar: packageJson.version,
        counts: {
          'passed': 1,
          'failed': 0,
          'expected failure': 0,
          'inconclusive': 0,
          'device offline': 1,
          'driver fault': 0,
        },
        tests: [
          {
            project: 'en-US',
            platform: 'android',
            file: 'tests/en.test.ts',
            name: 'Scenario: Passed',
            outcome: 'passed',
            taps: [{keys: 1, events: 0}],
            artifacts: ['en-US/passed/1/passed.json'],
          },
          {
            project: 'en-US',
            platform: 'android',
            file: 'tests/en.test.ts',
            name: 'Scenario: Device offline',
            outcome: 'device offline',
            reason: 'adb lost the device, so it was not retried',
            artifacts: ['en-US/device-offline/1/device-offline-fail.xml'],
          },
          {
            project: 'en-US',
            platform: 'android',
            file: 'tests/en.test.ts',
            name: 'Scenario: Skipped',
            artifacts: [],
          },
        ],
      },
      summary: [
        '`tests/en.test.ts`: 1 passed, 0 failed, 0 expected failure, 0 inconclusive, 1 device offline, 0 driver fault',
        '',
        '| # | Test | Outcome | Duration | Failure |',
        '| --- | --- | --- | --- | --- |',
        '| 1 | Scenario: Passed | passed | 23.4 s |  |',
        '| 2 | Scenario: Device offline | device offline | 23.4 s | the call threw |',
        '| 3 | Scenario: Skipped | not run |  |  |',
        '',
        '',
      ].join('\n'),
    })
  })

  test('lists the calls and the command when the command wrote no tests, so a failed command is no green verdict', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 2,
      getState: 'device',
      reported: true,
      records: {
        calls: [
          call({
            id: 'a',
            name: 'types kyou',
            directory: 'en-US/types-kyou/1',
            outcome: 'passed',
            state: 'complete',
            // A call that passed keeps its taps out of the summary, as a test that passed does.
            taps: [{keys: ['k'], events: [{type: 'input', data: 'k'}]}],
            artifacts: ['en-US/types-kyou/1/types-kyou.json'],
          }),
          call({
            id: 'b',
            name: 'types a candidate',
            outcome: 'unsupported',
            note: "Gboard cannot drive step 1 (compose): needs 'ja-JP'",
          }),
          // A mistake in the case, which never reached the driver and so has no state of its own. It
          // counts as `failed`, not as a fault: the case is what was wrong.
          call({
            id: 'malformed',
            name: 'runs a step that is not a step',
            outcome: 'failed',
            note: 'Malformed step 1: None is not a step',
          }),
          call({
            id: 'c',
            name: 'loses the device',
            directory: 'en-US/loses-the-device/1',
            outcome: 'driver fault',
            state: 'device-offline',
            note: 'adb lost the device, so it was not retried',
            reason: 'adb lost the device, so it was not retried',
            artifacts: ['en-US/loses-the-device/1/loses-the-device-fail.xml'],
          }),
        ],
      },
    })

    expect({verdict: result.verdict, summary: result.summary}).toEqual({
      verdict: {
        version: 1,
        thumbjar: packageJson.version,
        counts: {
          'passed': 1,
          'failed': 2,
          'expected failure': 0,
          'inconclusive': 0,
          'device offline': 1,
          'driver fault': 0,
        },
        // No runner named a project or a file, so both are empty, and every entry is one call, with the
        // command's own status as one more so a reader never takes a failed command for a green run.
        tests: [
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'types kyou',
            outcome: 'passed',
            taps: [{keys: 1, events: 1}],
            artifacts: ['en-US/types-kyou/1/types-kyou.json'],
          },
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'types a candidate',
            artifacts: [],
          },
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'runs a step that is not a step',
            outcome: 'failed',
            reason: 'Malformed step 1: None is not a step',
            artifacts: [],
          },
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'loses the device',
            outcome: 'device offline',
            reason: 'adb lost the device, so it was not retried',
            artifacts: ['en-US/loses-the-device/1/loses-the-device-fail.xml'],
          },
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'the command the run started',
            outcome: 'failed',
            reason: 'the command exited with status 2',
            artifacts: [],
          },
        ],
      },
      summary: [
        '``: 1 passed, 2 failed, 0 expected failure, 0 inconclusive, 1 device offline, 0 driver fault',
        '',
        '| # | Test | Outcome | Duration | Failure |',
        '| --- | --- | --- | --- | --- |',
        '| 1 | types kyou | passed | 23.4 s |  |',
        '| 2 | types a candidate | not run |  |  |',
        '| 3 | runs a step that is not a step | failed | 23.4 s | Malformed step 1: None is not a step |',
        '| 4 | loses the device | device offline | 23.4 s | adb lost the device, so it was not retried |',
        '| 5 | the command the run started | failed |  |  |',
        '',
        '',
      ].join('\n'),
    })
  })

  test('reports the device work a stopped run did reach, from the lines its workers left', async () => {
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        reported: true,
        records: {
          calls: [
            call({
              id: 'a',
              name: 'types kyou',
              outcome: 'passed',
              state: 'complete',
            }),
          ],
        },
      },
      {stopAt: 'command', signal: 'SIGINT'},
    )

    expect({
      status: result.status,
      tests: (result.verdict as {tests: Array<{name: string}>} | undefined)
        ?.tests,
    }).toEqual({
      status: 1,
      tests: [
        {
          project: '',
          platform: 'android',
          file: '',
          name: 'types kyou',
          outcome: 'passed',
          artifacts: [],
        },
        // The run was stopped, so the command it started did not pass, whatever its own status was.
        {
          project: '',
          platform: 'android',
          file: '',
          name: 'the command the run started',
          outcome: 'failed',
          reason: 'the command exited with status 1',
          artifacts: [],
        },
      ],
    })
  })

  test('appends the summary once when a stop lands after the run already reported', async () => {
    const result = await controlledRun(
      {
        prep: 0,
        tests: 1,
        getState: 'device',
        reported: true,
        records: {
          calls: [
            call({
              id: 'a',
              name: 'types kyou',
              outcome: 'passed',
              state: 'complete',
            }),
          ],
        },
      },
      // The stop lands in the device check, which runs after the test stage was reported.
      {stopAt: 'device check log', signal: 'SIGINT'},
    )

    expect({
      status: result.status,
      // One table, so a reader of the job summary sees each test once.
      tables: (result.summary ?? '').split('| # | Test |').length - 1,
      tests: (
        result.verdict as {tests: Array<{name: string}>} | undefined
      )?.tests.map((entry) => entry.name),
    }).toEqual({
      status: 1,
      tables: 1,
      tests: ['types kyou', 'the command the run started'],
    })
  })

  test("removes an earlier invocation's records in the target when out is a symlink, so the verdict holds only this run's", async () => {
    const elsewhere = keptDirectory()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      reported: true,
      outLink: elsewhere,
      // A device this run boots, which is the run that empties out, as `thumbjar run` always does.
      device: fakeDevice(),
      // What an earlier `thumbjar run` through the same link left behind, which this run must not report.
      earlierRecords: {
        calls: [
          call({
            id: 'old',
            name: 'OLD FAILURE',
            outcome: 'failed',
            state: 'faulted',
          }),
        ],
      },
      records: {
        calls: [
          call({
            id: 'new',
            name: 'types kyou',
            outcome: 'passed',
            state: 'complete',
          }),
        ],
      },
    })
    expect({
      status: result.status,
      sentinels: ['valuable.txt', 'kept/valuable.txt'].filter((file) =>
        existsSync(join(elsewhere, file)),
      ),
      verdict: result.verdict,
    }).toEqual({
      status: 0,
      // The link's target is the user's directory: this run removes its own records from it and nothing else.
      sentinels: ['valuable.txt', 'kept/valuable.txt'],
      verdict: {
        version: 1,
        thumbjar: packageJson.version,
        counts: {
          'passed': 1,
          'failed': 0,
          'expected failure': 0,
          'inconclusive': 0,
          'device offline': 0,
          'driver fault': 0,
        },
        tests: [
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'types kyou',
            outcome: 'passed',
            artifacts: [],
          },
        ],
      },
    })
  })

  test("stops before the command when a record of an earlier invocation could not be removed, so no run reports another's work", async () => {
    const elsewhere = keptDirectory()
    // A directory where the calls go, which the removal, an `rmSync` that is never recursive, cannot remove.
    mkdirSync(join(elsewhere, 'calls.jsonl'))
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      reported: true,
      outLink: elsewhere,
      device: fakeDevice(),
      records: {
        calls: [
          call({
            id: 'new',
            name: 'types kyou',
            outcome: 'passed',
            state: 'complete',
          }),
        ],
      },
    })
    expect({
      status: result.status,
      commands: result.calls.filter((line) => line.startsWith('command ')),
      failure: result.phases.filter((line) =>
        line.startsWith('RECORDS NOT CLEARED'),
      ),
      verdict: result.verdict,
      obstruction: statSync(join(elsewhere, 'calls.jsonl')).isDirectory(),
      sentinels: ['valuable.txt', 'kept/valuable.txt'].filter((file) =>
        existsSync(join(elsewhere, file)),
      ),
    }).toEqual({
      status: 1,
      // The command never ran, so it appended none of this run's calls to the record that stayed.
      commands: [],
      failure: [
        "RECORDS NOT CLEARED: <dir>/out/calls.jsonl (SystemError [ERR_FS_EISDIR]: Path is a directory: rm returned EISDIR (is a directory) <dir>/out/calls.jsonl). The command appends to the records, so it did not run: its verdict would have held another run's work as this run's.",
      ],
      verdict: undefined,
      // Neither what it could not remove nor anything else of the user's in the target was touched.
      obstruction: true,
      sentinels: ['valuable.txt', 'kept/valuable.txt'],
    })
  })

  test("archives the first attempt's records in the target when out is a symlink, so the retry's verdict holds only its own", async () => {
    const elsewhere = keptDirectory()
    const result = await controlledRun({
      // A first attempt whose command fails and whose device adb then has lost, which is retried.
      prep: 0,
      tests: 1,
      getState: 'none',
      reported: true,
      outLink: elsewhere,
      device: fakeDevice(),
      retry: {
        device: fakeDevice(),
        prep: 0,
        tests: 0,
        records: {
          calls: [
            call({
              id: 'retried',
              name: 'types kyou',
              outcome: 'passed',
              state: 'complete',
            }),
          ],
        },
      },
      records: {
        calls: [
          call({
            id: 'first',
            name: 'FIRST ATTEMPT FAILURE',
            outcome: 'failed',
            state: 'faulted',
          }),
        ],
      },
    })
    expect({
      status: result.status,
      sentinels: ['valuable.txt', 'kept/valuable.txt'].filter((file) =>
        existsSync(join(elsewhere, file)),
      ),
      verdict: result.verdict,
    }).toEqual({
      status: 0,
      sentinels: ['valuable.txt', 'kept/valuable.txt'],
      verdict: {
        version: 1,
        thumbjar: packageJson.version,
        counts: {
          'passed': 1,
          'failed': 0,
          'expected failure': 0,
          'inconclusive': 0,
          'device offline': 0,
          'driver fault': 0,
        },
        tests: [
          {
            project: '',
            platform: 'android',
            file: '',
            name: 'types kyou',
            outcome: 'passed',
            artifacts: [],
          },
        ],
      },
    })
  })

  test('writes no verdict for a command that passed without reaching a device or writing a test', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      reported: true,
    })

    expect({verdict: result.verdict, summary: result.summary}).toEqual({
      verdict: undefined,
      summary: undefined,
    })
  })

  test('still reports a command that failed before it typed, with nothing but its status to go on', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      reported: true,
    })

    expect(result.verdict).toEqual({
      version: 1,
      thumbjar: packageJson.version,
      counts: {
        'passed': 0,
        'failed': 1,
        'expected failure': 0,
        'inconclusive': 0,
        'device offline': 0,
        'driver fault': 0,
      },
      tests: [
        {
          project: '',
          platform: 'android',
          file: '',
          name: 'the command the run started',
          outcome: 'failed',
          reason: 'the command exited with status 1',
          artifacts: [],
        },
      ],
    })
  })

  test('names the platform of the device the run prepared for a command that failed with no records, not Android', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      reported: true,
      device: fakeSimulator(),
      iosBackend: fakeIosBackend({check: 'device'}),
    })

    expect(
      (result.verdict as {tests: Array<{name: string; platform: string}>})
        .tests,
    ).toEqual([
      {
        project: '',
        platform: 'ios',
        file: '',
        name: 'the command the run started',
        outcome: 'failed',
        reason: 'the command exited with status 1',
        artifacts: [],
      },
    ])
  })

  test("puts what thumbjar prepare read from an Android device on the run's entries, leaving out what is not text", async () => {
    const ranOn = {
      os: 'Android 16 (API 36)',
      build:
        'google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.D1/13818094:user/release-keys',
      model: 'sdk_gphone64_x86_64',
      keyboard: '15.1.08.726012951-preload-x86_64',
      browser: '133.0.6943.137',
      imageTag: 'google_apis_playstore',
      imageRevision: '7',
    }
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      reported: true,
      ranOn: JSON.stringify({...ranOn, appium: 4, unknown: 'x'}),
    })

    expect({
      ranOn: (result.verdict as {tests: Array<{ranOn?: unknown}>}).tests.map(
        (test) => test.ranOn,
      ),
      ranOnLine: result.summary
        ?.split('\n')
        .filter((line) => line.startsWith('Ran on:')),
    }).toEqual({
      ranOn: [ranOn],
      ranOnLine: [
        'Ran on: Android 16 (API 36), sdk_gphone64_x86_64, google_apis_playstore revision 7, Gboard 15.1.08.726012951-preload-x86_64, Chrome 133.0.6943.137',
      ],
    })
  })

  test('puts no ranOn on the entries of an Android run whose prep wrote no ran-on.json, and no Ran on line', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      reported: true,
    })

    expect({
      ranOn: (result.verdict as {tests: object[]}).tests.map((test) =>
        Object.hasOwn(test, 'ranOn'),
      ),
      ranOnLine: result.summary
        ?.split('\n')
        .filter((line) => line.startsWith('Ran on:')),
    }).toEqual({ranOn: [false], ranOnLine: []})
  })

  test('puts what the prepared device ran on every entry and under the summary table', async () => {
    const ranOn = {
      os: 'iOS 26.2',
      build: '23C54',
      model: 'iPhone 17',
      keyboard: 'en_US@sw=QWERTY;hw=Automatic',
      appium: '4.0.0',
    }
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      reported: true,
      device: fakeSimulator(),
      iosBackend: fakeIosBackend({check: 'device', ranOn}),
    })

    expect({
      tests: (result.verdict as {tests: unknown[]}).tests,
      ranOnLine: result.summary
        ?.split('\n')
        .filter((line) => line.startsWith('Ran on:')),
    }).toEqual({
      tests: [
        {
          project: '',
          platform: 'ios',
          file: '',
          name: 'the command the run started',
          outcome: 'failed',
          reason: 'the command exited with status 1',
          artifacts: [],
          ranOn,
        },
      ],
      ranOnLine: ['Ran on: iOS 26.2 (23C54), iPhone 17, Appium 4.0.0'],
    })
  })
})

describe('thumbjar run on a fresh emulator after the one it booted failed as infrastructure', () => {
  const PREPARE_JA =
    'pnpm exec thumbjar prepare --keyboard ja-JP --page-url http://localhost:8765/index.html --out-dir out --booted 1700000000'
  const PREPARE_EN =
    'pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:8765/index.html --out-dir out --booted 1700000000'
  const COMMAND_EN = 'command vitest run tests/en.test.ts'
  const DIAGNOSTICS = [
    'adb logcat -d -b crash',
    'adb shell dumpsys activity exit-info com.android.chrome',
    'adb exec-out screencap -p',
  ]

  /** One line of `calls.jsonl`, as a worker of the attempt's command writes it. */
  const recordedCall = (
    id: string,
    name: string,
    outcome: 'passed' | 'failed',
  ) => ({
    version: 1,
    started: 1700000000000,
    ended: 1700000023400,
    platform: 'android',
    keyboard: 'en-US',
    artifacts: [],
    id,
    name,
    outcome,
    state: outcome === 'passed' ? 'complete' : 'faulted',
  })

  test("closes it, writes RETRY, boots a fresh one and runs again when Gboard's dictionary never loaded, adding to the first run's timing, phases and emulator log", async () => {
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      device: fakeDevice({log: 'first boot\n'}),
      retry: {device: fakeDevice({log: 'second boot\n'}), prep: 0},
    })
    expect(result).toEqual({
      status: 0,
      calls: [
        PREPARE_JA,
        'adb get-state',
        PREPARE_JA,
        'command vitest run tests/en.test.ts',
        ...DIAGNOSTICS,
      ],
      events: [
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'close',
        'retry device:',
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'command ANDROID_SERIAL=emulator-5556',
        'adb logcat ANDROID_SERIAL=emulator-5556',
        'adb shell ANDROID_SERIAL=emulator-5556',
        'adb exec-out ANDROID_SERIAL=emulator-5556',
        'close',
      ],
      phases: [
        'http server',
        'device: emulator-5556 booted in 20s',
        `PREP FAILED: ${NEVER_LOADED}`,
        'device check: device',
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
        "DICTIONARY_RETRY: Gboard's Japanese dictionary never loaded, retrying once on a fresh emulator",
        "first run's files moved to <dir>/out/attempt-1",
        'http server',
        'device: emulator-5556 booted in 20s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=0',
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      ],
      timing: [
        'BOOTED at 1700000000',
        `PREP FAILED: ${NEVER_LOADED}`,
        'PREP DICTIONARY_NOT_LOADED',
        'CHECKED device',
        'RETRY',
        'BOOTED at 1700000000',
        'CHECKED skipped',
        'DONE',
      ],
      emulatorLog: 'first boot\nsecond boot\n',
    })
  })

  test('holds the same lease on the out directory at the first start and the retry start, and none after the run', async () => {
    const first = fakeDevice({log: 'first boot\n'})
    const second = fakeDevice({log: 'second boot\n'})
    const registry = `/tmp/thumbjar-leases-${process.getuid?.()}`
    // Only the entry for the out directory this run was given: other runs' entries are none of this test's business.
    let entry: string | undefined
    const tokens = () =>
      entry !== undefined && existsSync(entry) ? readdirSync(entry) : []
    const found: string[][] = []
    for (const fake of [first, second]) {
      const start = fake.device.start
      fake.device.start = (out, signal, note) => {
        const {dev, ino} = statSync(out, {bigint: true})
        entry = join(registry, `out-${dev}-${ino}`)
        found.push(tokens())
        return start(out, signal, note)
      }
    }
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      device: first,
      retry: {device: second, prep: 0},
    })
    expect(found[0]).toHaveLength(1)
    expect(found[0]![0]).toMatch(new RegExp(`^${process.pid}-[0-9a-f]{16}$`))
    expect({status: result.status, found, after: tokens()}).toEqual({
      status: 0,
      found: [found[0], found[0]],
      after: [],
    })
  })

  test("moves the first run's files but timing.txt, phases.log and emulator.log to out/attempt-1 before the retry, so the retry overwrites none", async () => {
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      device: fakeDevice({log: 'first boot\n'}),
      retry: {device: fakeDevice({log: 'second boot\n'}), prep: 0},
      prepFiles: true,
    })
    expect({status: result.status, files: result.files}).toEqual({
      status: 0,
      files: {
        'attempt-1/boot-logcat.txt': 'prep 1\n',
        'attempt-1/http.log': 'file',
        'boot-logcat.txt': 'prep 2\n',
        'chrome-exit-info.txt': 'file',
        'emulator.log': 'file',
        'final.png': 'file',
        'http.log': 'file',
        'logcat-crash.txt': 'file',
        'phases.log': 'file',
        // The retry's own session, which the tests it starts read. The first attempt's prep failed, so
        // that attempt never wrote one to move.
        'thumbjar-session.json': 'file',
        'timing.txt': 'file',
        'vitest.log': 'file',
      },
    })
  })

  test("moves the first run's records alone before the retry when out is a symlink, whose other files may not be this run's, and says the retry may overwrite them", async () => {
    const elsewhere = keptDirectory()
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      device: fakeDevice({log: 'first boot\n'}),
      retry: {device: fakeDevice({log: 'second boot\n'}), prep: 0},
      outLink: elsewhere,
    })
    expect({
      status: result.status,
      sentinels: ['valuable.txt', 'kept/valuable.txt'].filter((file) =>
        existsSync(join(elsewhere, file)),
      ),
      attempt: existsSync(join(elsewhere, 'attempt-1')),
      notes: result.phases.filter((line) => line.includes('first run')),
    }).toEqual({
      status: 0,
      sentinels: ['valuable.txt', 'kept/valuable.txt'],
      // The archive the records go to, which this first attempt wrote none of, so it is there and empty.
      attempt: true,
      notes: [
        "first run's records moved to <dir>/out/attempt-1, and out is a symlink, so the rest of the first run's files stay in it and the retry may overwrite them",
      ],
    })
  })

  test("stops the retry before its command when an unrelated attempt-1 file left the first attempt's records in out", async () => {
    const elsewhere = keptDirectory()
    // Something of the user's that happens to be named as the archive is, which the first attempt kept.
    writeFileSync(join(elsewhere, 'attempt-1'), 'not ours')
    const result = await controlledRun({
      // A first attempt whose command fails and whose device adb then has lost, which is retried.
      prep: 0,
      tests: 1,
      getState: 'none',
      reported: true,
      outLink: elsewhere,
      device: fakeDevice(),
      retry: {
        device: fakeDevice(),
        prep: 0,
        tests: 0,
        records: {calls: [recordedCall('retried', 'types kyou', 'passed')]},
      },
      records: {
        calls: [recordedCall('first', 'FIRST ATTEMPT FAILURE', 'failed')],
      },
    })
    expect({
      status: result.status,
      commands: result.calls.filter((line) => line.startsWith(COMMAND_EN)),
      failure: result.phases.filter((line) =>
        line.startsWith('RECORDS NOT CLEARED'),
      ),
      reported: (
        result.verdict as {tests: Array<{name: string}>} | undefined
      )?.tests.map((entry) => entry.name),
      obstruction: readFileSync(join(elsewhere, 'attempt-1'), 'utf8'),
    }).toEqual({
      status: 1,
      // Only the first attempt's command ran: the retry's would have appended its calls to the first's.
      commands: [COMMAND_EN],
      failure: [
        `RECORDS NOT CLEARED: <dir>/out/verdict.json (Error: EEXIST: file already exists, mkdir '<dir>/out/attempt-1'), <dir>/out/calls.jsonl (Error: EEXIST: file already exists, mkdir '<dir>/out/attempt-1'). The command appends to the records, so it did not run: its verdict would have held another run's work as this run's.`,
      ],
      // The first attempt's own verdict, which no retry was reported into.
      reported: ['FIRST ATTEMPT FAILURE', 'the command the run started'],
      obstruction: 'not ours',
    })
  })

  test('stops the retry before its command when a record the archive could not take stayed in out', async () => {
    const elsewhere = keptDirectory()
    // A directory where the first attempt's calls would go, which only that one move then fails on.
    mkdirSync(join(elsewhere, 'attempt-1/calls.jsonl'), {recursive: true})
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'none',
      reported: true,
      outLink: elsewhere,
      device: fakeDevice(),
      retry: {
        device: fakeDevice(),
        prep: 0,
        tests: 0,
        records: {calls: [recordedCall('retried', 'types kyou', 'passed')]},
      },
      records: {
        calls: [recordedCall('first', 'FIRST ATTEMPT FAILURE', 'failed')],
      },
    })
    expect({
      status: result.status,
      commands: result.calls.filter((line) => line.startsWith(COMMAND_EN)),
      failure: result.phases.filter((line) =>
        line.startsWith('RECORDS NOT CLEARED'),
      ),
      // The verdict the move did take, which the retry neither read back nor added to.
      archived: existsSync(join(elsewhere, 'attempt-1/verdict.json')),
      left: existsSync(join(elsewhere, 'calls.jsonl')),
    }).toEqual({
      status: 1,
      commands: [COMMAND_EN],
      failure: [
        `RECORDS NOT CLEARED: <dir>/out/calls.jsonl (Error: EISDIR: illegal operation on a directory, rename '<dir>/out/calls.jsonl' -> '<dir>/out/attempt-1/calls.jsonl'). The command appends to the records, so it did not run: its verdict would have held another run's work as this run's.`,
      ],
      archived: true,
      left: true,
    })
  })

  test('writes no verdict or summary from records the archive left when a stop lands before the retry reaches its command', async () => {
    const elsewhere = keptDirectory()
    // A directory where the first attempt's calls would go, which only that one move then fails on.
    mkdirSync(join(elsewhere, 'attempt-1/calls.jsonl'), {recursive: true})
    const result = await controlledRun(
      {
        prep: 0,
        tests: 1,
        getState: 'none',
        reported: true,
        outLink: elsewhere,
        device: fakeDevice(),
        retry: {device: fakeDevice(), prep: 0, tests: 0},
        records: {
          calls: [recordedCall('first', 'FIRST ATTEMPT FAILURE', 'failed')],
        },
      },
      {stopAt: 'retry prepare', signal: 'SIGINT'},
    )
    expect({
      status: result.status,
      left: existsSync(join(elsewhere, 'calls.jsonl')),
      verdict: existsSync(join(elsewhere, 'verdict.json')),
      // The first attempt's own table, and no second one from the records it left.
      tables: (result.summary ?? '').split('| # | Test |').length - 1,
    }).toEqual({status: 1, left: true, verdict: false, tables: 1})
  }, 15_000)

  test('stops the retry before its command when a record the archive could not take is a dangling symlink', async () => {
    const elsewhere = keptDirectory()
    // A directory where the first attempt's tests would go, which only that one move then fails on.
    mkdirSync(join(elsewhere, 'attempt-1/tests.jsonl'), {recursive: true})
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'none',
      reported: true,
      outLink: elsewhere,
      device: fakeDevice(),
      // A link to nothing, which `existsSync` follows and so reads as no record at all.
      leavesLinks: {'tests.jsonl': join(elsewhere, 'nowhere.jsonl')},
      retry: {
        device: fakeDevice(),
        prep: 0,
        tests: 0,
        records: {calls: [recordedCall('retried', 'types kyou', 'passed')]},
      },
      records: {
        calls: [recordedCall('first', 'FIRST ATTEMPT FAILURE', 'failed')],
      },
    })
    expect({
      status: result.status,
      commands: result.calls.filter((line) => line.startsWith(COMMAND_EN)),
      failure: result.phases.filter((line) =>
        line.startsWith('RECORDS NOT CLEARED'),
      ).length,
    }).toEqual({status: 1, commands: [COMMAND_EN], failure: 1})
  })

  test.each([
    ['a directory outside out', 'directory'],
    ['a file', 'file'],
  ] as const)(
    'stops the retry before its command when attempt-1 is a symlink to %s, writing nothing through it',
    async (_name, kind) => {
      const elsewhere = keptDirectory()
      const outside = keptDirectory()
      const target =
        kind === 'directory' ? outside : join(outside, 'valuable.txt')
      symlinkSync(target, join(elsewhere, 'attempt-1'))
      const result = await controlledRun({
        prep: 0,
        tests: 1,
        getState: 'none',
        reported: true,
        outLink: elsewhere,
        device: fakeDevice(),
        retry: {
          device: fakeDevice(),
          prep: 0,
          tests: 0,
          records: {calls: [recordedCall('retried', 'types kyou', 'passed')]},
        },
        records: {
          calls: [recordedCall('first', 'FIRST ATTEMPT FAILURE', 'failed')],
        },
      })
      expect({
        status: result.status,
        commands: result.calls.filter((line) => line.startsWith(COMMAND_EN)),
        failure: result.phases.filter(
          (line) =>
            line.startsWith('RECORDS NOT CLEARED') &&
            line.includes('/out/attempt-1 is a symlink'),
        ).length,
        written:
          kind === 'directory'
            ? readdirSync(outside).sort()
            : readFileSync(target, 'utf8'),
      }).toEqual({
        status: 1,
        commands: [COMMAND_EN],
        failure: 1,
        written: kind === 'directory' ? ['kept', 'valuable.txt'] : 'valuable',
      })
    },
    60_000,
  )

  test('runs again when the emulator it spawned never finished booting, and returns the second run’s status', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      device: fakeDevice({
        spawned: true,
        startError:
          'the thumbjar emulator did not come online on adb as emulator-5556 within 360s',
      }),
      retry: {device: fakeDevice(), prep: 0},
    })
    expect({
      status: result.status,
      calls: result.calls,
      events: result.events,
      timing: result.timing,
      retry: result.phases.filter((line) => /RETRY/.test(line)),
    }).toEqual({
      // The retry's test failure on a reachable device is its own result.
      status: 1,
      calls: [PREPARE_EN, COMMAND_EN, 'adb get-state', ...DIAGNOSTICS],
      events: [
        'start',
        'close',
        'retry device:',
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'command ANDROID_SERIAL=emulator-5556',
        'adb logcat ANDROID_SERIAL=emulator-5556',
        'adb shell ANDROID_SERIAL=emulator-5556',
        'adb exec-out ANDROID_SERIAL=emulator-5556',
        'close',
      ],
      timing: [
        'CHECKED skipped',
        'RETRY',
        'BOOTED at 1700000000',
        'CHECKED device',
        'DONE',
      ],
      retry: [
        'BOOT_RETRY: the emulator never booted, retrying once on a fresh emulator',
      ],
    })
  })

  test('runs again when adb lost the emulator after the tests failed', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'none',
      device: fakeDevice(),
      retry: {device: fakeDevice(), prep: 0},
    })
    expect({
      status: result.status,
      timing: result.timing,
      retry: result.phases.filter((line) => /RETRY/.test(line)),
    }).toEqual({
      status: 1,
      timing: [
        'BOOTED at 1700000000',
        'CHECKED lost',
        'DONE',
        'RETRY',
        'BOOTED at 1700000000',
        'CHECKED lost',
        'DONE',
      ],
      retry: [
        'DEVICE_LOST_RETRY: adb lost the device after boot, retrying once on a fresh emulator',
      ],
    })
  })

  test('never runs a third time when the retry fails as infrastructure too', async () => {
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      retry: {device: fakeDevice(), prep: 3, prepFailure: NEVER_LOADED},
    })
    expect({
      status: result.status,
      events: result.events,
      retries: result.timing.filter((line) => line === 'RETRY').length,
    }).toEqual({
      status: 1,
      events: [
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'close',
        'retry device:',
        'start',
        'prepare ANDROID_SERIAL=emulator-5556',
        'close',
      ],
      retries: 1,
    })
  })

  test.each([
    {
      name: 'a test failure on a reachable device',
      prep: 0,
      tests: 1,
      device: () => fakeDevice(),
    },
    {
      name: 'a failure on a reused emulator it did not boot',
      prep: 3,
      tests: 0,
      device: () => fakeDevice({boots: false}),
    },
    {
      name: 'a failure on an emulator it could not close',
      prep: 3,
      tests: 0,
      device: () => fakeDevice({closes: false}),
    },
    {
      name: 'a missing AVD, where it spawned no emulator',
      prep: 0,
      tests: 0,
      device: () =>
        fakeDevice({startError: 'there is no thumbjar AVD to boot'}),
    },
  ])('never runs again after $name', async ({prep, tests, device}) => {
    const first = device()
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep,
      ...(prep === 3 ? {prepFailure: NEVER_LOADED} : {}),
      tests,
      getState: 'device',
      device: first,
      retry: {device: fakeDevice(), prep: 0},
    })
    expect({
      status: result.status,
      retried: result.events!.slice(
        result.events!.indexOf('retry device:') + 1,
      ),
      timing: result.timing.filter((line) => line === 'RETRY'),
    }).toEqual({status: 1, retried: [], timing: []})
  })

  test('never runs again after it was stopped while it closed the emulator', async () => {
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      device: fakeDevice({signalsDuringClose: ['SIGINT']}),
      retry: {device: fakeDevice(), prep: 0},
    })
    expect({
      status: result.status,
      retried: result.events!.slice(
        result.events!.indexOf('retry device:') + 1,
      ),
    }).toEqual({status: 1, retried: []})
  })
})

const ESCAPE = String.fromCharCode(27)
// Every escape sequence the terminal's checklist and Vitest's reporter write, for the tests that read the words.
const ANSI = new RegExp(`${ESCAPE}\\[[\\d;]*m`, 'g')
// Any cursor move or erase, which the checklist must never write: it only ever appends.
const CURSOR = new RegExp(`${ESCAPE}\\[[\\d;]*[ABCDEFGHJKSTf]`, 'g')

describe('thumbjar run in a terminal', () => {
  // The kind of output `thumbjar prepare` passes through: the diagnose dump, adb's own lines, its PHASE lines.
  const PREP_OUTPUT = {
    stdout:
      'PHASE 00:00:00 settle start\nGboard 15.1.08 subtypes: en-US qwerty, ja-JP qwerty\nPHASE 00:00:02 diagnose start\n',
    stderr: '* daemon not running; starting now at tcp:5037\n',
  }

  test('prints one line per stage and keeps the prep’s own output in prepare.log, where every PHASE line still goes to phases.log', async () => {
    const device = fakeDevice()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      prepOutput: PREP_OUTPUT,
      device,
      tty: true,
    })
    expect({
      status: result.status,
      printed: result.printed,
      phases: result.phases,
      prepareLog: result.prepareLog,
    }).toEqual({
      status: 0,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u2713 emulator-5556 booted     20s',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        '  \u2713 closed the thumbjar emulator emulator-5556 (pid 42)',
        '  logs in out/',
      ],
      // Unchanged: every PHASE line still goes to the file.
      phases: [
        'http server',
        'device: emulator-5556 booted in 20s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=0',
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      ],
      prepareLog: `${PREP_OUTPUT.stdout}${PREP_OUTPUT.stderr}`,
    })
  })

  test('colours the checklist: red for what failed, green for what did not, dim for a duration or a path', async () => {
    // What a terminal that takes colour gives `styleText`; a reader with NO_COLOR gets the same words with none.
    vi.stubEnv('FORCE_COLOR', '1')
    vi.stubEnv('NO_COLOR', undefined)
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'none',
      prepOutput: PREP_OUTPUT,
      device: fakeDevice(),
      // The lost device is retried once, on an emulator that cannot boot.
      retry: {
        device: fakeDevice({startError: 'there is no thumbjar AVD to boot'}),
        prep: 0,
      },
      tty: true,
    })
    const lines = result.bytes!.stdout.split('\n')
    expect({
      // The failures, in red, before anything else: a run that broke must read as broken.
      red: lines.filter((line) => line.includes(`${ESCAPE}[31m`)),
      green: lines.filter((line) => line.includes(`${ESCAPE}[32m`)),
      dim: lines.filter((line) => line.includes(`${ESCAPE}[2m`)),
    }).toEqual({
      red: [
        `  ${ESCAPE}[31m\u2717${ESCAPE}[39m ${ESCAPE}[31mtests rc=1${ESCAPE}[39m`,
        `  ${ESCAPE}[31m\u2717${ESCAPE}[39m ${ESCAPE}[31mdevice check: lost${ESCAPE}[39m`,
        `  ${ESCAPE}[31m\u2717${ESCAPE}[39m ${ESCAPE}[31mPREP FAILED: there is no thumbjar AVD to boot${ESCAPE}[39m`,
      ],
      green: [
        `  ${ESCAPE}[32m\u2713${ESCAPE}[39m emulator-5556 booted     ${ESCAPE}[2m20s${ESCAPE}[22m`,
        `  ${ESCAPE}[32m\u2713${ESCAPE}[39m device prepared for en-US  ${ESCAPE}[2m0s${ESCAPE}[22m`,
        `  ${ESCAPE}[32m\u2713${ESCAPE}[39m closed the thumbjar emulator emulator-5556 (pid 42)`,
      ],
      dim: [
        `${ESCAPE}[1mthumbjar${ESCAPE}[22m  vitest run tests/en.test.ts ${ESCAPE}[2m\u00b7${ESCAPE}[22m en-US keyboard`,
        `  ${ESCAPE}[32m\u2713${ESCAPE}[39m emulator-5556 booted     ${ESCAPE}[2m20s${ESCAPE}[22m`,
        `  ${ESCAPE}[36m\u25b8${ESCAPE}[39m preparing device for en-US  ${ESCAPE}[2mout/prepare.log${ESCAPE}[22m`,
        `  ${ESCAPE}[32m\u2713${ESCAPE}[39m device prepared for en-US  ${ESCAPE}[2m0s${ESCAPE}[22m`,
        `  ${ESCAPE}[36m\u25b8${ESCAPE}[39m running the command      ${ESCAPE}[2mvitest run tests/en.test.ts${ESCAPE}[22m`,
        // The retry's own head.
        `${ESCAPE}[1mthumbjar${ESCAPE}[22m  vitest run tests/en.test.ts ${ESCAPE}[2m\u00b7${ESCAPE}[22m en-US keyboard`,
        `  ${ESCAPE}[2mlogs in out/${ESCAPE}[22m`,
      ],
    })
  })

  test('writes no cursor move or erase, so a line printed while a stage ran is still there under it', async () => {
    const warning = 'ExperimentalWarning: WASI is an experimental feature'
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      prepOutput: PREP_OUTPUT,
      // Something other than the run writes to the terminal between the ▸ and the ✓ of the prep stage.
      duringPrep: warning,
      device: fakeDevice(),
      tty: true,
    })
    expect({
      printed: result.printed,
      // Nothing of the account moves the cursor or erases a row: it only ever appends.
      cursor: result.bytes!.stdout.match(CURSOR) ?? [],
    }).toEqual({
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u2713 emulator-5556 booted     20s',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        // The warning the run neither sent nor knows about, kept where the reader saw it.
        warning,
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        '  \u2713 closed the thumbjar emulator emulator-5556 (pid 42)',
        '  logs in out/',
      ],
      cursor: [],
    })
  })

  test('marks the boot when the emulator log path has a space in it', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      prepOutput: PREP_OUTPUT,
      device: fakeDevice({
        logsBoot: true,
        bootLog: '/tmp/My Projects/out/emulator.log',
      }),
      tty: true,
    })
    expect(result.printed).toContain(
      '  \u25b8 booting the thumbjar emulator  /tmp/My Projects/out/emulator.log',
    )
  })

  test('reads the boot as the other stages do, ▸ then ✓, with the wait between them left to phases.log', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      prepOutput: PREP_OUTPUT,
      device: fakeDevice({logsBoot: true}),
      tty: true,
    })
    expect({printed: result.printed, phases: result.phases}).toEqual({
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u25b8 booting the thumbjar emulator  out/emulator.log',
        '  \u2713 emulator-5556 booted     20s',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        '  \u2713 closed the thumbjar emulator emulator-5556 (pid 42)',
        '  logs in out/',
      ],
      // The wait is still written, as every PHASE line is: only the terminal is spared it.
      phases: [
        'http server',
        'device: booting the thumbjar emulator, its output in <dir>/out/emulator.log',
        'device: waiting for emulator-5556 to finish booting',
        'device: emulator-5556 booted in 20s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=0',
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      ],
    })
  })

  test('is unchanged off a terminal: every PHASE line and the prep’s own output go to stdout, and no prepare.log is written', async () => {
    const device = fakeDevice()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      prepOutput: PREP_OUTPUT,
      device,
      tty: false,
    })
    expect({
      status: result.status,
      printed: result.printed,
      prepareLog: result.prepareLog,
    }).toEqual({
      status: 0,
      printed: [
        'PHASE http server',
        'PHASE device: emulator-5556 booted in 20s',
        'BOOTED',
        // The prep's own lines, passed straight through as they always were.
        'PHASE settle start',
        'Gboard 15.1.08 subtypes: en-US qwerty, ja-JP qwerty',
        'PHASE diagnose start',
        '* daemon not running; starting now at tcp:5037',
        'PHASE command start, vitest run tests/en.test.ts',
        'PHASE tests rc=0',
        'DONE',
        'PHASE device: closed the thumbjar emulator emulator-5556 (pid 42)',
      ],
      prepareLog: undefined,
    })
  })

  // The guard on what CI and every pipe read: each stream's exact bytes, to the last newline and escape. The run's
  // clock and time zone are fixed rather than the output normalised, so there is nothing left for a change to hide
  // behind. This must hold for the run as it was before the terminal account existed.
  test('writes the same bytes to stdout and the same bytes to stderr off a terminal, escapes and trailing newlines included', async () => {
    const device = fakeDevice()
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'none',
      prepOutput: PREP_OUTPUT,
      // Vitest's reporter, colours and cursor moves and all, with no newline after its last line.
      testsOutput: {
        stdout:
          '\u001b[2K\u001b[1G \u001b[32m✓\u001b[39m android/tests/en.test.ts \u001b[2m(3 tests)\u001b[22m 1200ms\n\n\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m 1 failed',
        stderr: '\u001b[31mstderr | android/tests/en.test.ts\u001b[39m\nboom',
      },
      device,
      // The lost device is retried once, on an emulator that cannot boot.
      retry: {
        device: fakeDevice({startError: 'there is no thumbjar AVD to boot'}),
        prep: 0,
      },
      tty: false,
      frozen: true,
    })
    expect({status: result.status, bytes: result.bytes}).toEqual({
      status: 1,
      bytes: {
        stdout: `PHASE 22:13:20 http server
PHASE 22:13:20 device: emulator-5556 booted in 20s
BOOTED at ${FROZEN_CLOCK}
${PREP_OUTPUT.stdout}PHASE 22:13:20 command start, vitest run tests/en.test.ts
\u001b[2K\u001b[1G \u001b[32m✓\u001b[39m android/tests/en.test.ts \u001b[2m(3 tests)\u001b[22m 1200ms

\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m 1 failed\u001b[31mstderr | android/tests/en.test.ts\u001b[39m
boomPHASE 22:13:20 tests rc=1
PHASE 22:13:20 device check: lost
DONE at ${FROZEN_CLOCK}
PHASE 22:13:20 device: closed the thumbjar emulator emulator-5556 (pid 42)
PHASE 22:13:20 DEVICE_LOST_RETRY: adb lost the device after boot, retrying once on a fresh emulator
PHASE 22:13:20 first run's files moved to <dir>/out/attempt-1
PHASE 22:13:20 http server
PHASE 22:13:20 PREP FAILED: there is no thumbjar AVD to boot
`,
        // The prep's stderr stays on stderr, and nothing of stdout's reaches it.
        stderr: PREP_OUTPUT.stderr,
      },
    })
  })

  test('prints a failed prep’s reason in full, then the output it had sent to the log', async () => {
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 1,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      prepOutput: PREP_OUTPUT,
      tty: true,
    })
    expect({
      status: result.status,
      printed: result.printed,
      prepareLog: result.prepareLog,
    }).toEqual({
      status: 1,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 ja-JP keyboard',
        '',
        '  \u25b8 preparing device for ja-JP  out/prepare.log',
        `  \u2717 PREP FAILED: ${NEVER_LOADED}`,
        // Everything the prep had written while the terminal was not watching.
        'PHASE settle start',
        'Gboard 15.1.08 subtypes: en-US qwerty, ja-JP qwerty',
        'PHASE diagnose start',
        '* daemon not running; starting now at tcp:5037',
        '  logs in out/',
      ],
      prepareLog: `${PREP_OUTPUT.stdout}${PREP_OUTPUT.stderr}`,
    })
  })

  test('prints a failed prep that logged no reason, which has only its stderr to show', async () => {
    const result = await controlledRun({
      prep: 1,
      tests: 0,
      getState: 'device',
      prepOutput: {
        stderr:
          "adb: device 'emulator-5556' not found\nnode:internal/process/promises: Unhandled rejection\n",
      },
      tty: true,
    })
    expect({
      status: result.status,
      printed: result.printed,
      prepareLog: result.prepareLog,
    }).toEqual({
      status: 1,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2717 the preparation failed with status 1',
        "adb: device 'emulator-5556' not found",
        'node:internal/process/promises: Unhandled rejection',
        '  logs in out/',
      ],
      prepareLog:
        "adb: device 'emulator-5556' not found\nnode:internal/process/promises: Unhandled rejection\n",
    })
  })

  test('prints every line of a prep that failed over several, whether or not its last line ended', async () => {
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 1,
      prepFailure: 'the page never answered',
      tests: 0,
      getState: 'device',
      prepOutput: {
        stdout: 'PHASE 00:00:00 page check start\n',
        stderr:
          'Error: the page at http://localhost:8765/index.html never answered\n    at page (page.ts:1:1)\n    at prepare (prepare.ts:2:2)',
      },
      tty: true,
    })
    expect({status: result.status, printed: result.printed}).toEqual({
      status: 1,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 ja-JP keyboard',
        '',
        '  \u25b8 preparing device for ja-JP  out/prepare.log',
        '  \u2717 PREP FAILED: the page never answered',
        'PHASE page check start',
        'Error: the page at http://localhost:8765/index.html never answered',
        '    at page (page.ts:1:1)',
        '    at prepare (prepare.ts:2:2)',
        '  logs in out/',
      ],
    })
  })

  test('prints a failed test stage’s status, and keeps the device check that found the device quiet', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'device',
      prepOutput: PREP_OUTPUT,
      tty: true,
    })
    expect({status: result.status, printed: result.printed}).toEqual({
      status: 1,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        // The status a killed test process leaves behind when its reporter printed nothing.
        '  \u2717 tests rc=1',
        '  logs in out/',
      ],
    })
  })

  test('prints a device the check no longer finds, which explains the test stage’s failure', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 1,
      getState: 'none',
      tty: true,
    })
    expect({status: result.status, printed: result.printed}).toEqual({
      status: 1,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        '  \u2717 tests rc=1',
        '  \u2717 device check: lost',
        '  logs in out/',
      ],
    })
  })

  test('prints the diagnostics’ own failure after tests that passed, where the run still returns 0', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      screencap: 1,
      tty: true,
    })
    expect({status: result.status, printed: result.printed}).toEqual({
      // The tests passed, so there is no out directory to name: the line itself is the whole account of it.
      status: 0,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        '  \u2717 diagnostics after the tests rc=1',
        '  logs in out/',
      ],
    })
  })

  test('names the out directory when a stage throws, and throws on with the error unchanged', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      diagnosticsError: 'adb was removed from PATH mid-run',
      tty: true,
    })
    expect({thrown: result.thrown, printed: result.printed}).toEqual({
      thrown: 'Error: adb was removed from PATH mid-run',
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        '  logs in out/',
      ],
    })
  })

  test('prints an emulator that survived the close, which no out directory explains', async () => {
    const device = fakeDevice({closes: false})
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device,
      tty: true,
    })
    expect({status: result.status, printed: result.printed}).toEqual({
      status: 1,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u2713 emulator-5556 booted     20s',
        '  \u25b8 preparing device for en-US  out/prepare.log',
        '  \u2713 device prepared for en-US  0s',
        '  \u25b8 running the command      vitest run tests/en.test.ts',
        '',
        '  \u2717 DEVICE NOT CLOSED: the thumbjar emulator emulator-5556 (pid 42) is still running',
        '  logs in out/',
      ],
    })
  })

  test('prints the failure before any device work, where there is no out directory to name yet', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice({startError: 'there is no thumbjar AVD to boot'}),
      tty: true,
    })
    expect({status: result.status, printed: result.printed}).toEqual({
      status: 1,
      printed: [
        '',
        'thumbjar  vitest run tests/en.test.ts \u00b7 en-US keyboard',
        '',
        '  \u2717 PREP FAILED: there is no thumbjar AVD to boot',
        '  logs in out/',
      ],
    })
  })
})

describe('thumbjar run waits for its page server to listen', () => {
  const left = (files: Record<string, string> | undefined) =>
    Object.keys(files ?? {})

  test('starts the command for a server that listens after the page check budget', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      server: 'late',
    })
    expect({
      status: result.status,
      command: result.calls.filter((call) => call.startsWith('command')),
    }).toEqual({
      status: 0,
      command: ['command vitest run tests/en.test.ts'],
    })
  }, 30_000)

  test('fails when the server ends before it listens, and starts no command', async () => {
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      server: 'exits',
      prepFiles: true,
    })
    expect({
      status: result.status,
      calls: result.calls,
      failed: result.phases.includes(
        'PREP FAILED: the page server stopped before it listened, see http.log',
      ),
      files: left(result.files),
    }).toEqual({
      status: 1,
      calls: [],
      failed: true,
      files: ['http.log', 'phases.log', 'timing.txt'],
    })
  })

  test('a stop while it waits for the listening line ends the run before the prep, the session and the command', async () => {
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        device: fakeDevice(),
        served: true,
        prepFiles: true,
      },
      {stopAt: 'page listening', signal: 'SIGINT'},
    )
    expect({
      status: result.status,
      serverStopped: result.serverStopped,
      calls: result.calls,
      files: left(result.files),
    }).toEqual({
      status: 1,
      serverStopped: true,
      calls: [],
      files: ['http.log', 'phases.log', 'verdict.json'],
    })
  }, 15_000)
})

describe('thumbjar run on a page at --url, with and without --server', () => {
  const left = (files: Record<string, string> | undefined) =>
    Object.keys(files ?? {})

  /**
   * A dev server for `--server`: it writes its pid to the file it is given, says it started, and answers 200 for
   * every request on the port it is given, logging each.
   */
  const SERVER = `import {writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
const [pidFile, port] = process.argv.slice(2)
writeFileSync(pidFile, String(process.pid))
console.log('dev server starting')
createServer((request, response) => {
  console.log(request.method + ' ' + request.url)
  response.end('<!doctype html>')
}).listen(Number(port), '127.0.0.1')
`

  /** A server on `port` that answers 200 to everything, for as long as the test runs. */
  const answering = async (port: string) => {
    const server = createServer((_request, response) => response.end())
    await new Promise<void>((listening) =>
      server.listen(Number(port), '127.0.0.1', listening),
    )
    onTestFinished(() => {
      server.close()
      server.closeAllConnections()
    })
  }

  test.each(['android', 'ios'])(
    'waits for the --server page response before starting the %s device',
    async (platform) => {
      const device = platform === 'ios' ? fakeSimulator() : fakeDevice()
      const requested = Promise.withResolvers<ServerResponse>()
      const gate = createServer((_request, response) =>
        requested.resolve(response),
      )
      const gatePort = freePort()
      await new Promise<void>((resolve) =>
        gate.listen(Number(gatePort), '127.0.0.1', resolve),
      )
      onTestFinished(() => {
        gate.close()
      })
      const running = controlledRun({
        prep: 0,
        tests: 0,
        getState: 'device',
        device,
        ...(platform === 'ios' ? {iosBackend: fakeIosBackend()} : {}),
        url: 'http://localhost:PORT/',
        pageServer: `node -e "const http = require('node:http'); http.createServer((request, response) => http.get('http://127.0.0.1:${gatePort}', page => page.pipe(response))).listen(PORT, '127.0.0.1')"`,
      })
      const response = await Promise.race([
        requested.promise,
        running.then(() => {
          throw new Error('run finished before requesting the page')
        }),
      ])
      const beforeReady = [...device.events]
      response.end()
      expect((await running).status).toEqual(0)
      expect(beforeReady).not.toContain('start')
      expect(device.events).toContain('start')
    },
  )

  test('starts the --server command through the shell, waits for the URL, opens it on the device and stops the server after the command', async () => {
    const tools = pathTools()
    vi.stubEnv('PATH', tools.path)
    vi.stubEnv('ANDROID_SERIAL', undefined)
    const device = fakeDevice({adb: tools.sdkAdb})
    const port = freePort()
    const kept = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-server-')))
    onTestFinished(() => rmSync(kept, {recursive: true, force: true}))
    const server = join(kept, 'server.mjs')
    const pidFile = join(kept, 'server.pid')
    writeFileSync(server, SERVER)
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device,
      earlierFiles: ['stale.txt'],
      port,
      served: true,
      session: true,
      httpLog: true,
      url: 'http://localhost:PORT/app/',
      // `&&` keeps the shell as the server's parent, so only stopping the whole group stops the server.
      pageServer: `node ${server} ${pidFile} PORT && echo exited`,
    })
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(result.earlier).toEqual([])
    expect(device.paths[0]).toEqual(
      `other adb=${tools.sdkAdb} helper=${join(tools.first, 'helper')} PATH after a directory of adb alone`,
    )
    expect(device.events.slice(0, 4)).toEqual([
      'other ANDROID_SERIAL=',
      'start',
      'prepare ANDROID_SERIAL=emulator-5556',
      'command ANDROID_SERIAL=emulator-5556',
    ])
    expect({
      status: result.status,
      served: result.served,
      serverStopped: result.serverStopped,
      serverAlive: processAlive(pid),
      httpLog: result.httpLog,
      prep: result.calls[0],
      command: result.calls.filter((call) => call.startsWith('command')),
      pageUrl: (result.session as {pageUrl?: string}).pageUrl,
      phases: result.phases,
    }).toEqual({
      status: 0,
      served: `node ${server} ${pidFile} PORT && echo exited`,
      serverStopped: true,
      serverAlive: false,
      httpLog: 'dev server starting\nGET /app/\n',
      prep: `pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:${port}/app/ --out-dir out --booted 1700000000`,
      command: ['command vitest run tests/en.test.ts'],
      pageUrl: `http://localhost:${port}/app/`,
      phases: [
        'http server',
        'device: emulator-5556 booted in 20s',
        'command start, vitest run tests/en.test.ts',
        'tests rc=0',
        'device: closed the thumbjar emulator emulator-5556 (pid 42)',
      ],
    })
  })

  test('fails before it starts the --server command when something already answers at the URL', async () => {
    const port = freePort()
    await answering(port)
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      port,
      served: true,
      prepFiles: true,
      url: 'http://localhost:PORT/',
      pageServer: 'node -e 0',
    })
    expect({
      status: result.status,
      served: result.served,
      calls: result.calls,
      phases: result.phases,
      files: left(result.files),
    }).toEqual({
      status: 1,
      served: undefined,
      calls: [],
      phases: [
        'http server',
        `PREP FAILED: something already answers at http://localhost:${port}/, and --server starts its own server there: stop the one that answers, or leave out --server to test it`,
      ],
      files: ['phases.log', 'timing.txt'],
    })
  })

  test('fails, naming the exit and http.log, when the --server command exits before the URL answers', async () => {
    const port = freePort()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      port,
      served: true,
      prepFiles: true,
      httpLog: true,
      url: 'http://localhost:PORT/',
      pageServer: 'echo "Port PORT is already in use" >&2; exit 3',
    })
    expect({
      status: result.status,
      calls: result.calls,
      httpLog: result.httpLog,
      phases: result.phases,
      files: left(result.files),
    }).toEqual({
      status: 1,
      calls: [],
      httpLog: `Port ${port} is already in use\n`,
      phases: [
        'http server',
        `PREP FAILED: the page server exited with status 3 before http://localhost:${port}/ answered, see http.log`,
      ],
      files: ['http.log', 'phases.log', 'timing.txt'],
    })
  })

  test('fails, naming the page and http.log, when the --server command listens but has no page at the URL', async () => {
    const port = freePort()
    const device = fakeDevice()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device,
      port,
      served: true,
      prepFiles: true,
      url: 'http://localhost:PORT/missing.html',
      pageServer: `node ${fileURLToPath(new URL('../prepare/serve.ts', import.meta.url))} DIR/dist PORT`,
    })
    expect(device.events).not.toContain('start')
    expect(result.timing).toEqual(['CHECKED skipped'])
    expect({
      status: result.status,
      serverStopped: result.serverStopped,
      calls: result.calls,
      phases: result.phases,
      files: left(result.files),
    }).toEqual({
      status: 1,
      serverStopped: true,
      calls: [],
      phases: [
        'http server',
        `PREP FAILED: no test page at http://localhost:${port}/missing.html, see http.log`,
      ],
      files: ['http.log', 'phases.log', 'timing.txt'],
    })
  })

  test('fails on the exit, not on the missing page, when the --server command listens and then exits before the page is ready', async () => {
    const port = freePort()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      port,
      served: true,
      prepFiles: true,
      httpLog: true,
      url: 'http://localhost:PORT/',
      // Answers 503, which the page check retries, until it exits.
      pageServer: `node -e "require('node:http').createServer((q, r) => { r.statusCode = 503; r.end() }).listen(PORT, '127.0.0.1', () => console.log('listening')); setTimeout(() => process.exit(4), 1500)"`,
    })
    expect({
      status: result.status,
      calls: result.calls,
      httpLog: result.httpLog,
      phases: result.phases,
      files: left(result.files),
    }).toEqual({
      status: 1,
      calls: [],
      httpLog: 'listening\n',
      phases: [
        'http server',
        `PREP FAILED: the page server exited with status 4 before http://localhost:${port}/ answered, see http.log`,
      ],
      files: ['http.log', 'phases.log', 'timing.txt'],
    })
  })

  test('fails when the --server command never takes a connection within its start limit, and stops it', async () => {
    const port = freePort()
    const kept = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-server-')))
    onTestFinished(() => rmSync(kept, {recursive: true, force: true}))
    const shellFile = join(kept, 'shell.pid')
    const childFile = join(kept, 'child.pid')
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      port,
      served: true,
      prepFiles: true,
      httpLog: true,
      url: 'http://localhost:PORT/',
      serverStartSeconds: 1,
      pageServer: `echo $$ > ${shellFile}; sleep 60 & echo $! > ${childFile}; echo starting; wait`,
    })
    expect({
      status: result.status,
      serverStopped: result.serverStopped,
      shellAlive: processAlive(Number(readFileSync(shellFile, 'utf8'))),
      childAlive: processAlive(Number(readFileSync(childFile, 'utf8'))),
      httpLog: result.httpLog,
      calls: result.calls,
      phases: result.phases,
    }).toEqual({
      status: 1,
      serverStopped: true,
      shellAlive: false,
      childAlive: false,
      httpLog: 'starting\n',
      calls: [],
      phases: [
        'http server',
        `PREP FAILED: nothing answered at http://localhost:${port}/ within 1s of starting the page server, see http.log`,
      ],
    })
  }, 15_000)

  /** A `--server` command through the shell that records its shell's and its server's pids, and answers the page 200 for every server (`always`), none (`never`) or the first only (`first`), 503 otherwise. */
  const shellServer = (kept: string, answers: 'always' | 'never' | 'first') => {
    const server = join(kept, 'server.mjs')
    writeFileSync(
      server,
      `import {appendFileSync, existsSync, readFileSync} from 'node:fs'
import {createServer} from 'node:http'
const [pids, port, answers] = process.argv.slice(2)
// Whether an earlier server of this test, whose pids the file holds, is still running.
const earlier = existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\\n') : []
const alive = earlier.filter((pid) => { try { process.kill(Number(pid), 0); return true } catch { return false } })
appendFileSync(pids, process.pid + '\\n')
createServer((request, response) => { response.statusCode = answers === 'always' || (answers === 'first' && earlier.length === 0) ? 200 : 503; response.end() })
  .listen(Number(port), '127.0.0.1', () => console.log('attempt ' + (earlier.length + 1) + ', earlier alive: ' + alive.length))
`,
    )
    return {
      pids: join(kept, 'server.pids'),
      shells: join(kept, 'shell.pids'),
      command: (port: string) =>
        `echo $$ >> ${join(kept, 'shell.pids')}; node ${server} ${join(kept, 'server.pids')} ${port} ${answers} && echo exited`,
    }
  }

  const free = (port: string) =>
    new Promise<boolean>((resolve) => {
      const probe = createServer()
      probe.once('error', () => resolve(false))
      probe.listen(Number(port), '127.0.0.1', () =>
        probe.close(() => resolve(true)),
      )
    })

  const pidsOf = (file: string) =>
    readFileSync(file, 'utf8').trim().split('\n').map(Number)

  test('stops the ready server and its shell when the device fails to start', async () => {
    const port = freePort()
    const server = shellServer(keptDirectory(), 'always')
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice({startError: 'boot failed'}),
      port,
      url: 'http://localhost:PORT/',
      pageServer: server.command('PORT'),
    })
    expect(result.status).toEqual(1)
    expect(result.phases).toEqual(['http server', 'PREP FAILED: boot failed'])
    expect(result.calls).toEqual([])
    expect(result.timing).toEqual(['CHECKED skipped'])
    expect(
      [...pidsOf(server.pids), ...pidsOf(server.shells)].filter(processAlive),
    ).toEqual([])
    expect(await free(port)).toEqual(true)
  })

  test('reports a page server exit during boot and skips prep and the command', async () => {
    const server = shellServer(keptDirectory(), 'always')
    const device = fakeDevice()
    const start = device.device.start
    device.device.start = async (...args) => {
      process.kill(pidsOf(server.pids)[0]!, 'SIGTERM')
      await vi.waitFor(() =>
        expect(
          vi.mocked(processes.execute).mock.settledResults.at(-1)?.type,
        ).toEqual('fulfilled'),
      )
      return start(...args)
    }
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device,
      url: 'http://localhost:PORT/',
      pageServer: `${server.command('PORT')}; exit 7`,
    })
    expect(result.status).toEqual(1)
    expect(result.calls).toEqual([])
    expect(result.phases).toEqual([
      'http server',
      'device: emulator-5556 booted in 20s',
      'PREP FAILED: the page server exited with status 7 while the device started, see http.log',
      'device: closed the thumbjar emulator emulator-5556 (pid 42)',
    ])
    expect(result.timing).toEqual(['BOOTED at 1700000000', 'CHECKED skipped'])
  })

  test.each([
    {stopAt: 'server polling', signal: 'SIGINT'},
    {stopAt: 'server polling', signal: 'none'},
    {stopAt: 'device boot', signal: 'SIGINT'},
    {stopAt: 'device boot', signal: 'none'},
  ] as const)(
    'stops the shell and server during $stopAt with signal $signal or the run deadline',
    async ({stopAt, signal}) => {
      const port = freePort()
      const kept = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-server-')))
      onTestFinished(() => rmSync(kept, {recursive: true, force: true}))
      const booting = stopAt === 'device boot'
      const server = shellServer(kept, booting ? 'always' : 'never')
      const result = await controlledRun(
        {
          prep: 0,
          tests: 0,
          getState: 'device',
          device: fakeDevice(),
          port,
          served: true,
          prepFiles: true,
          url: 'http://localhost:PORT/',
          pageServer: server.command('PORT'),
        },
        {stopAt, signal, runSeconds: 3},
      )
      expect(result.events).toEqual(booting ? ['start', 'close'] : ['close'])
      expect(result.phases).toEqual([
        'http server',
        ...(booting ? ['device: booting'] : []),
        ...(signal === 'none'
          ? [
              'RUN TIMED OUT: thumbjar run stopped itself after 3 seconds, its own limit, retry included',
            ]
          : []),
        ...(booting
          ? ['device: closed the thumbjar emulator emulator-5556 (pid 42)']
          : []),
      ])
      expect(left(result.files)).toEqual([
        'http.log',
        'phases.log',
        'verdict.json',
      ])
      expect({
        status: result.status,
        serverStopped: result.serverStopped,
        calls: result.calls,
        alive: [...pidsOf(server.pids), ...pidsOf(server.shells)].filter(
          processAlive,
        ),
        portFree: await free(port),
      }).toEqual({
        status: 1,
        serverStopped: true,
        calls: [],
        alive: [],
        portFree: true,
      })
    },
    15_000,
  )

  test('stops the shell and its child when a stop arrives while the run waits for a --server command that has not opened its port', async () => {
    const port = freePort()
    const kept = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-server-')))
    onTestFinished(() => rmSync(kept, {recursive: true, force: true}))
    const shellFile = join(kept, 'shell.pid')
    const childFile = join(kept, 'child.pid')
    const result = await controlledRun(
      {
        prep: 0,
        tests: 0,
        getState: 'device',
        device: fakeDevice(),
        port,
        served: true,
        prepFiles: true,
        url: 'http://localhost:PORT/',
        pageServer: `echo $$ > ${shellFile}; sleep 60 & echo $! > ${childFile}; wait`,
      },
      {stopAt: 'server startup', readyFile: childFile, signal: 'SIGINT'},
    )
    expect({
      status: result.status,
      serverStopped: result.serverStopped,
      calls: result.calls,
      shellAlive: processAlive(Number(readFileSync(shellFile, 'utf8'))),
      childAlive: processAlive(Number(readFileSync(childFile, 'utf8'))),
    }).toEqual({
      status: 1,
      serverStopped: true,
      calls: [],
      shellAlive: false,
      childAlive: false,
    })
  }, 15_000)

  test('stops the first attempt’s shell and server, and frees its port, before the retry starts its own', async () => {
    const port = freePort()
    const kept = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-server-')))
    onTestFinished(() => rmSync(kept, {recursive: true, force: true}))
    const server = shellServer(kept, 'always')
    const result = await controlledRun({
      keyboard: 'ja-JP',
      prep: 3,
      prepFailure: NEVER_LOADED,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      retry: {device: fakeDevice(), prep: 0},
      port,
      served: true,
      httpLog: true,
      url: 'http://localhost:PORT/',
      pageServer: server.command('PORT'),
    })
    // Each server says how many earlier ones were still running when it started: none, and the retry reached it.
    expect(result.firstHttpLog).toEqual('attempt 1, earlier alive: 0\n')
    expect({
      status: result.status,
      httpLog: result.httpLog,
      servers: pidsOf(server.pids).length,
      alive: [...pidsOf(server.pids), ...pidsOf(server.shells)].filter(
        processAlive,
      ),
      portFree: await free(port),
    }).toEqual({
      status: 0,
      httpLog: 'attempt 2, earlier alive: 0\n',
      servers: 2,
      alive: [],
      portFree: true,
    })
  }, 30_000)

  test('stops the shell and server of an interrupted retry too, and the first attempt’s was already gone', async () => {
    const port = freePort()
    const kept = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-server-')))
    onTestFinished(() => rmSync(kept, {recursive: true, force: true}))
    const server = shellServer(kept, 'first')
    const result = await controlledRun(
      {
        keyboard: 'ja-JP',
        prep: 3,
        prepFailure: NEVER_LOADED,
        tests: 0,
        getState: 'device',
        device: fakeDevice(),
        retry: {device: fakeDevice(), prep: 0},
        port,
        served: true,
        httpLog: true,
        url: 'http://localhost:PORT/',
        pageServer: server.command('PORT'),
      },
      {stopAt: 'retry server polling', signal: 'SIGINT'},
    )
    expect({
      status: result.status,
      serverStopped: result.serverStopped,
      httpLog: result.httpLog,
      servers: pidsOf(server.pids).length,
      alive: [...pidsOf(server.pids), ...pidsOf(server.shells)].filter(
        processAlive,
      ),
      portFree: await free(port),
    }).toEqual({
      status: 1,
      serverStopped: true,
      httpLog: 'attempt 2, earlier alive: 0\n',
      servers: 2,
      alive: [],
      portFree: true,
    })
  }, 30_000)

  test('starts nothing for --url without --server, and runs the command on the page that already answers', async () => {
    const port = freePort()
    await answering(port)
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      port,
      served: true,
      prepFiles: true,
      url: 'http://localhost:PORT/',
    })
    expect({
      status: result.status,
      served: result.served,
      prep: result.calls[0],
      command: result.calls.filter((call) => call.startsWith('command')),
      http: left(result.files).includes('http.log'),
    }).toEqual({
      status: 0,
      served: undefined,
      prep: `pnpm exec thumbjar prepare --keyboard en-US --page-url http://localhost:${port}/ --out-dir out --booted 1700000000`,
      command: ['command vitest run tests/en.test.ts'],
      http: false,
    })
  })

  test('fails before the prep and the command for --url without --server when nothing answers there', async () => {
    const port = freePort()
    const result = await controlledRun({
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      port,
      prepFiles: true,
      url: 'http://localhost:PORT/',
    })
    expect({
      status: result.status,
      calls: result.calls,
      phases: result.phases,
      files: left(result.files),
    }).toEqual({
      status: 1,
      calls: [],
      phases: [
        'http server',
        `PREP FAILED: no test page at http://localhost:${port}/`,
      ],
      files: ['phases.log', 'timing.txt'],
    })
  })
})

describe('thumbjar run stopped while its page check waits for the page', () => {
  const left = (files: Record<string, string> | undefined) =>
    Object.keys(files ?? {})

  test.each([
    {name: 'SIGINT', stop: {signal: 'SIGINT' as const}},
    {
      name: 'the run deadline',
      stop: {signal: 'none' as const, runSeconds: 2},
    },
  ])(
    'on Android, $name stops before the prep, the session and the command, and stops the server without booting the emulator',
    async ({stop}) => {
      const device = fakeDevice()
      const result = await controlledRun(
        {
          prep: 0,
          tests: 0,
          getState: 'device',
          device,
          served: true,
          prepFiles: true,
        },
        {stopAt: 'page check', ...stop},
      )
      expect({
        status: result.status,
        serverStopped: result.serverStopped,
        calls: result.calls,
        events: result.events,
        phases: result.phases,
        files: left(result.files),
      }).toEqual({
        status: 1,
        serverStopped: true,
        calls: [],
        events: ['close'],
        phases:
          stop.signal === 'SIGINT'
            ? ['http server']
            : [
                'http server',
                'RUN TIMED OUT: thumbjar run stopped itself after 2 seconds, its own limit, retry included',
              ],
        // The stop's own verdict is written, as for any stopped run; no session file is.
        files: ['http.log', 'phases.log', 'verdict.json'],
      })
    },
    15_000,
  )

  test.each([
    {name: 'SIGINT', stop: {signal: 'SIGINT' as const}},
    {
      name: 'the run deadline',
      stop: {signal: 'none' as const, runSeconds: 2},
    },
  ])(
    'on iOS, $name stops before the prep, the session and the command, and stops the server without booting the simulator',
    async ({stop}) => {
      const backend = fakeIosBackend()
      const result = await controlledRun(
        {
          prep: 0,
          tests: 0,
          getState: 'device',
          device: fakeSimulator(),
          iosBackend: backend,
          served: true,
          prepFiles: true,
        },
        {stopAt: 'page check', ...stop},
      )
      expect({
        status: result.status,
        serverStopped: result.serverStopped,
        stages: backend.stages,
        calls: result.calls,
        phases: result.phases,
        files: left(result.files),
      }).toEqual({
        status: 1,
        serverStopped: true,
        stages: ['choose en-US'],
        calls: [],
        phases:
          stop.signal === 'SIGINT'
            ? ['http server']
            : [
                'http server',
                'RUN TIMED OUT: thumbjar run stopped itself after 2 seconds, its own limit, retry included',
              ],
        // The stop's own verdict is written, as for any stopped run; no session file is.
        files: ['http.log', 'phases.log', 'verdict.json'],
      })
    },
    15_000,
  )
})

test('returns 1 when run is stopped by SIGTERM', async () => {
  await interruptOnDevice({
    stopAt: 'command',
    getState: 'device',
    signal: 'SIGTERM',
    tests: 0,
  })
  expect(lastRunExit).toEqual(1)
}, 15_000)

test('returns 1 when run is stopped by SIGINT', async () => {
  await interruptOnDevice({
    stopAt: 'command',
    getState: 'device',
    signal: 'SIGINT',
    tests: 0,
  })
  expect(lastRunExit).toEqual(1)
}, 15_000)

test('empties out when SIGINT stops the device choice, before the run has an out directory', async () => {
  const result = await controlledRun(
    {
      prep: 0,
      tests: 0,
      getState: 'device',
      device: fakeDevice(),
      earlierFiles: ['en-stale-fail.xml', 'nested/old.txt'],
      earlierTiming: ['BOOTED at 1600000000', 'DONE at 1600000001'],
    },
    {stopAt: 'device choice', signal: 'SIGINT'},
  )
  expect({
    status: result.status,
    earlier: result.earlier,
    calls: result.calls,
    timing: result.timing,
  }).toEqual({
    status: 1,
    earlier: [],
    calls: [],
    timing: ['BOOTED'],
  })
}, 15_000)

function thumbjarRunOnFakeDevice(options: {
  /** The command the run starts, which the fake `thumbjar` shell runs as `command`. */
  command?: string[]
  /** The keyboard to prepare, `en-US` unless given. */
  keyboard?: string
  /** The page the run serves the directory of, relative to the working directory. */
  page?: string
  /** Give the run an SDK whose emulator boots the thumbjar AVD, with no device running, as on a CI runner. */
  boots?: boolean
  /** The lines an earlier boot's run left in `phases.log`, as the retry finds them. */
  earlierPhases?: string[]
  /** Files an earlier run left in `out`, relative to it, as a working tree that is not a fresh checkout has them. */
  earlierFiles?: string[]
  /** Symlinks an earlier run left in `out`, by name and target, which are the link's to remove, not its target's. */
  earlierLinks?: Record<string, string>
  /** Symlinks the first attempt's command leaves in `out`, by name and target, as a worker that died mid-write does. */
  leavesLinks?: Record<string, string>
  /** Make `out` itself a symlink to this target, as a project that keeps its output somewhere else has it. */
  outLink?: string
  /** Paths no run may remove, absolute or relative to the working directory, reported as those that survived. */
  sentinels?: string[]
  port?: string
  prep: number
  /** The PREP FAILED line's reason the fake prep logs to `phases.log`, as `thumbjar prepare` does. */
  prepFailure?: string
  /** The status the command exits with. */
  tests: number
  getState: 'device' | 'none' | 'stalled' | 'hung'
}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-run-')))
  const port = options.port ?? freePort()
  const shown = shownPort(options.port, port)
  try {
    const bin = join(directory, 'bin')
    const calls = join(directory, 'calls.log')
    deviceTree(directory)
    if (options.outLink !== undefined) {
      symlinkSync(options.outLink, join(directory, 'out'))
    } else if (
      options.earlierPhases !== undefined ||
      options.earlierFiles !== undefined ||
      options.earlierLinks !== undefined
    ) {
      mkdirSync(join(directory, 'out'))
    }
    if (options.earlierPhases !== undefined) {
      writeFileSync(
        join(directory, 'out/phases.log'),
        options.earlierPhases
          .map((line) => `PHASE 00:00:00 ${line}\n`)
          .join(''),
      )
    }
    for (const file of options.earlierFiles ?? []) {
      mkdirSync(dirname(join(directory, 'out', file)), {
        recursive: true,
      })
      writeFileSync(join(directory, 'out', file), 'earlier')
    }
    for (const [name, target] of Object.entries(options.earlierLinks ?? {})) {
      symlinkSync(target, join(directory, 'out', name))
    }
    writeFileSync(
      join(bin, 'commands.sh'),
      `#!/usr/bin/env bash
case "$*" in
  "exec thumbjar prepare"*)
    echo "pnpm $*" >> ${calls}
    ${options.prepFailure === undefined ? '' : `printf 'PHASE 00:00:00 PREP FAILED: %s\\n' ${shellString(options.prepFailure)} >> out/phases.log`}
    exit ${options.prep}
    ;;
  command) echo "command THUMBJAR_SESSION=$(basename "\${THUMBJAR_SESSION:-none}")" >> ${calls}; exit ${options.tests} ;;
esac
`,
    )
    // With \`boots\` the run boots the emulator: adb lists it once the fake emulator is up and until it exits.
    // Elsewhere \`thumbjar run\` finds a running emulator of the thumbjar AVD and reuses it.
    const listed = options.boots
      ? `[ -e ${join(directory, 'emulator-up')} ] && printf 'emulator-5554\\tdevice\\n'`
      : `printf 'emulator-5554\\tdevice\\n'`
    writeFileSync(
      join(bin, 'adb'),
      `#!/usr/bin/env bash
case "$*" in
  "logcat -v time") exit 0 ;;
  devices) printf 'List of devices attached\n'; ${listed}; exit 0 ;;
  "-s emulator-5554 emu avd name") printf 'thumbjar\r\nOK\r\n' ;;
  "-s emulator-5554 shell getprop sys.boot_completed") echo 1 ;;
  "-s emulator-5554 shell input keyevent 82"|"-s emulator-5554 shell settings put global "*) ;;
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
    if (options.boots) {
      // The SDK's emulator: lists the thumbjar AVD, and boots it as emulator-5554 until SIGTERM, logging each boot.
      const up = join(directory, 'emulator-up')
      mkdirSync(join(directory, 'sdk/emulator'), {recursive: true})
      writeFileSync(
        join(directory, 'sdk/emulator/emulator'),
        `#!/usr/bin/env bash
if [ "$1" = -list-avds ]; then echo thumbjar; exit 0; fi
echo "emulator $*" >> ${calls}
touch ${up}
trap 'rm -f ${up}; exit 0' TERM
while :; do sleep 0.1; done
`,
      )
      chmodSync(join(directory, 'sdk/emulator/emulator'), 0o755)
    }

    const main = fileURLToPath(new URL('../bin.ts', import.meta.url))
    // The command the run starts: a shell that records it ran and exits with the status the test chose.
    const command = options.command ?? [
      '/bin/bash',
      join(bin, 'commands.sh'),
      'command',
    ]
    mkdirSync(join(directory, 'avd'))
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      // An SDK without platform-tools, so the run finds the fake adb on PATH, not a real SDK's, and with \`boots\`
      // the fake emulator.
      ANDROID_HOME: options.boots ? join(directory, 'sdk') : directory,
      // The AVD folder `thumbjar setup android` created, which the run boots nothing without.
      ANDROID_AVD_HOME: join(directory, 'avd'),
      NODE_PATH: '',
      THUMBJAR_KEYBOARD: undefined,
      THUMBJAR_PAGE_URL: undefined,
      THUMBJAR_PAGE_PORT: undefined,
      THUMBJAR_BOOTED: undefined,
      // A hosted runner sets none.
      DISPLAY: undefined,
      ANDROID_SERIAL: undefined,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${hooks(directory)}`,
    }
    const status = childProcesses.spawnSync(
      process.execPath,
      [
        main,
        'run',
        '--device',
        'android',
        '--keyboard',
        options.keyboard ?? 'en-US',
        '--page',
        options.page ?? 'dist/index.html',
        '--port',
        port,
        '--',
        ...command,
      ],
      {cwd: directory, encoding: 'utf8', env},
    ).status
    const out = join(directory, 'out')
    return {
      status,
      ...(options.earlierFiles === undefined
        ? {}
        : {
            earlier: options.earlierFiles.filter((file) =>
              existsSync(join(out, file)),
            ),
          }),
      ...(options.earlierLinks === undefined
        ? {}
        : {
            links: Object.keys(options.earlierLinks).filter((name) =>
              existsSync(join(out, name)),
            ),
          }),
      ...(options.sentinels === undefined
        ? {}
        : {
            sentinels: options.sentinels.filter((path) =>
              existsSync(resolve(directory, path)),
            ),
          }),
      calls: existsSync(calls)
        ? readFileSync(calls, 'utf8')
            .trimEnd()
            .split('\n')
            .map((call) =>
              shown(call)
                .replace(/ --booted \d+( --reused)?$/, ' --booted BOOTED$1')
                .replaceAll(`${directory}/`, ''),
            )
        : [],
      phases: readFileSync(join(out, 'phases.log'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) =>
          shown(line)
            .replace(/^PHASE \d\d:\d\d:\d\d /, '')
            .replaceAll(directory, '<dir>')
            .replace(/ \(pid \d+\)/, ' (pid PID)')
            .replace(/ booted in \d+s$/, ' booted in 0s'),
        ),
      timing: readFileSync(join(out, 'timing.txt'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => line.replace(/ at \d+$/, '')),
    }
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
}

describe('thumbjar run on an out directory another run holds', () => {
  /**
   * What a refused run writes to stderr, and all it writes there: `out` as that run was given it, and the PID of the
   * run holding it.
   */
  const refusal = (out: string, pid: number | undefined) =>
    `thumbjar run: ${out} is in use by another process (PID ${pid}). This run did not start and changed nothing there.\n` +
    `Check which run is using the directory and wait for it to finish before trying again. Do not use files in ${out} as results of this run.\n`

  /**
   * Real `thumbjar run` processes over a fake adb, whose command writes a live record and an artifact into out
   * and then waits on a request to `gate` until the test answers it. Every process, server and directory goes
   * when the test ends, passing or not.
   */
  async function cli() {
    const children: childProcesses.ChildProcess[] = []
    const directories: string[] = []
    const holds: ServerResponse[] = []
    const arrived = new EventEmitter()
    // Once open, the command no longer waits.
    let open = false
    const gate = createServer((request, response) => {
      if (open) {
        response.end()
        return
      }
      holds.push(response)
      arrived.emit('held')
    })
    onTestFinished(() => {
      for (const {pid, exitCode} of children) {
        if (exitCode === null && pid !== undefined) {
          try {
            process.kill(-pid, 'SIGKILL')
          } catch {}
        }
      }
      gate.closeAllConnections()
      gate.close()
      for (const directory of directories) {
        rmSync(directory, {recursive: true, force: true})
      }
    })
    await new Promise<void>((done) => gate.listen(0, '127.0.0.1', done))
    const gateUrl = `http://127.0.0.1:${(gate.address() as {port: number}).port}/`
    /** Rejects when `promise` has not settled in `seconds`, and clears its timer when it does. */
    const bounded = async <Result>(
      promise: Promise<Result>,
      what: string,
      seconds = 30,
    ) => {
      let timer: NodeJS.Timeout | undefined
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, fail) => {
            timer = setTimeout(
              () => fail(new Error(`${what} did not happen in ${seconds}s`)),
              seconds * 1000,
            )
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    /** A working directory with the fake tools and the command, and the hook its runs import. */
    const tree = () => {
      const directory = realpathSync(
        mkdtempSync(join(tmpdir(), 'thumbjar-twice-')),
      )
      directories.push(directory)
      deviceTree(directory)
      const bin = join(directory, 'bin')
      writeFileSync(join(bin, 'commands.sh'), '#!/usr/bin/env bash\nexit 0\n')
      writeFileSync(
        join(bin, 'adb'),
        `#!/usr/bin/env bash
case "$*" in
  devices) printf 'List of devices attached\\nemulator-5554\\tdevice\\n' ;;
  "-s emulator-5554 emu avd name") printf 'thumbjar\\r\\nOK\\r\\n' ;;
esac
`,
      )
      chmodSync(join(bin, 'commands.sh'), 0o755)
      chmodSync(join(bin, 'adb'), 0o755)
      const command = join(directory, 'command.mjs')
      writeFileSync(
        command,
        `import {appendFileSync,writeFileSync} from 'node:fs'
appendFileSync('out/calls.jsonl','{"id":"live"}\\n')
writeFileSync('out/live.txt','live')
await fetch(${JSON.stringify(gateUrl)})
`,
      )
      // Written once: a run reads it while the directory's other runs start.
      const hook = hooks(directory)
      const out = join(directory, 'out')
      const files = () =>
        Object.fromEntries(
          (readdirSync(out, {recursive: true}) as string[])
            .filter((name) => statSync(join(out, name)).isFile())
            .map((name) => [name, readFileSync(join(out, name), 'utf8')]),
        )
      return {directory, bin, command, hook, out, files}
    }
    type Tree = ReturnType<typeof tree>
    /** Starts `thumbjar run` in `where`, over its fake adb and the device `device` names, on a port of its own. */
    const start = (
      where: Tree,
      options: {device?: 'android' | 'ios'; serial?: string} = {},
    ) => {
      const child = childProcesses.spawn(
        process.execPath,
        [
          fileURLToPath(new URL('../bin.ts', import.meta.url)),
          'run',
          '--device',
          options.device ?? 'android',
          '--keyboard',
          'en-US',
          '--page',
          'dist/index.html',
          '--port',
          freePort(),
          '--',
          process.execPath,
          where.command,
        ],
        {
          cwd: where.directory,
          detached: true,
          env: {
            ...process.env,
            PATH: `${where.bin}:${process.env.PATH}`,
            ANDROID_HOME: where.directory,
            NODE_PATH: '',
            THUMBJAR_KEYBOARD: undefined,
            THUMBJAR_PAGE_URL: undefined,
            THUMBJAR_PAGE_PORT: undefined,
            THUMBJAR_BOOTED: undefined,
            DISPLAY: undefined,
            ANDROID_SERIAL: options.serial,
            NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${where.hook}`,
          },
        },
      )
      children.push(child)
      const written = {stdout: '', stderr: ''}
      child.stdout!.on('data', (chunk) => (written.stdout += chunk))
      child.stderr!.on('data', (chunk) => (written.stderr += chunk))
      const closed = new Promise<number | null>((done) =>
        child.once('close', (status) => done(status)),
      )
      return {child, written, closed}
    }
    type Started = ReturnType<typeof start>
    /** Resolves once `count` commands have reached the gate, and fails if `run` ends before that. */
    const held = (count: number, run: Started) =>
      bounded(
        Promise.race([
          new Promise<void>((done) => {
            const check = () => {
              if (holds.length >= count) {
                arrived.off('held', check)
                done()
              }
            }
            arrived.on('held', check)
            check()
          }),
          run.closed.then((status) => {
            throw new Error(
              `the run ended with ${status} before its command reached the gate: ${JSON.stringify(run.written)}`,
            )
          }),
        ]),
        'the run reaching its command',
      )
    const ended = (run: Started) => bounded(run.closed, 'the run ending', 20)
    return {
      tree,
      start,
      held,
      ended,
      release: () => holds.forEach((response) => response.end()),
      openGate: () => {
        open = true
        holds.forEach((response) => response.end())
      },
    }
  }

  test('refuses a second run before clearing active output', async () => {
    const {tree, start, held, ended, release} = await cli()
    const where = tree()
    const owner = start(where)
    await held(1, owner)
    const live = where.files()
    expect(Object.keys(live).sort()).toEqual([
      'calls.jsonl',
      'http.log',
      'live.txt',
      'logcat.txt',
      'phases.log',
      'thumbjar-session.json',
      'timing.txt',
      'vitest.log',
    ])
    // A device adb does not list fails the second run at the choice, so only the shared out can refuse it.
    const second = start(where, {serial: 'emulator-9999'})
    expect({
      status: await ended(second),
      stdout: second.written.stdout,
      stderr: second.written.stderr,
      files: where.files(),
    }).toEqual({
      status: 1,
      stdout: '',
      stderr: refusal(where.out, owner.child.pid),
      files: live,
    })
    release()
    expect(await ended(owner)).toEqual(0)
    const finished = where.files()
    expect([
      finished['live.txt'],
      finished['phases.log']?.includes('tests rc=0'),
    ]).toEqual(['live', true])
  }, 60_000)

  test('refuses a run in another directory whose out links to the active one, and leaves a run with its own out alone', async () => {
    const {tree, start, held, ended, release} = await cli()
    const where = tree()
    const owner = start(where)
    await held(1, owner)
    const live = where.files()
    const linked = tree()
    symlinkSync(where.out, linked.out)
    // A device adb does not list fails the second run at the choice, so only the shared out can refuse it.
    const second = start(linked, {serial: 'emulator-9999'})
    expect({
      status: await ended(second),
      stderr: second.written.stderr,
      files: where.files(),
    }).toEqual({
      status: 1,
      stderr: refusal(linked.out, owner.child.pid),
      files: live,
    })
    // The same two directories' runs would collide on nothing else: one with an out of its own runs beside the owner.
    const apart = start(tree())
    await held(2, apart)
    release()
    expect([await ended(owner), await ended(apart)]).toEqual([0, 0])
  }, 90_000)

  test('refuses an iOS run for the out directory an Android run holds, before it looks for a simulator', async () => {
    const {tree, start, held, ended, release} = await cli()
    const where = tree()
    const owner = start(where)
    await held(1, owner)
    const live = where.files()
    const second = start(where, {device: 'ios'})
    expect({
      status: await ended(second),
      stderr: second.written.stderr,
      files: where.files(),
    }).toEqual({
      status: 1,
      stderr: refusal(where.out, owner.child.pid),
      files: live,
    })
    release()
    expect(await ended(owner)).toEqual(0)
  }, 60_000)

  test('frees the out directory when its run completes, is stopped or is killed', async () => {
    const {tree, start, held, ended, release, openGate} = await cli()
    const where = tree()
    const first = start(where)
    await held(1, first)
    const refused = start(where, {serial: 'emulator-9999'})
    expect([await ended(refused), refused.written.stderr]).toEqual([
      1,
      refusal(where.out, first.child.pid),
    ])
    release()
    expect(await ended(first)).toEqual(0)
    // Finished: the next run takes the directory.
    const stopped = start(where)
    await held(2, stopped)
    stopped.child.kill('SIGTERM')
    await ended(stopped)
    // Stopped by a signal: the next run takes it again.
    const killed = start(where)
    await held(3, killed)
    process.kill(-killed.child.pid!, 'SIGKILL')
    await ended(killed)
    // Killed without a chance to clean up: its claim names a process that is gone, so the next run takes it.
    openGate()
    expect(await ended(start(where))).toEqual(0)
  }, 120_000)

  test('refuses an out directory while an unrelated process has the recorded PID', async () => {
    const {tree, start, ended, openGate} = await cli()
    const where = tree()
    // Start with output from a completed run.
    openGate()
    expect(await ended(start(where))).toEqual(0)
    const registry = `/tmp/thumbjar-leases-${process.getuid!()}`
    const {dev, ino} = statSync(where.out, {bigint: true})
    const entry = join(registry, `out-${dev}-${ino}`)
    if (!existsSync(registry)) {
      mkdirSync(registry, {mode: 0o700, recursive: true})
    }
    expect(lstatSync(registry).isDirectory()).toEqual(true)
    // Not a run: it only waits for its stdin to close.
    const stranger = childProcesses.spawn(
      process.execPath,
      ['-e', 'process.stdin.resume()'],
      {stdio: ['pipe', 'ignore', 'ignore']},
    )
    const gone = new Promise<void>((done) =>
      stranger.once('exit', () => done()),
    )
    const token = join(entry, `${stranger.pid}-0123456789abcdef`)
    let made = false
    // Removes only the two directories made here, whatever else the registry holds.
    onTestFinished(async () => {
      if (stranger.exitCode === null && stranger.signalCode === null) {
        stranger.kill('SIGKILL')
      }
      await gone
      if (made) {
        for (const path of [token, entry]) {
          try {
            rmdirSync(path)
          } catch {}
        }
      }
    })
    // The claim a run left when it was killed, whose PID the stranger now has.
    mkdirSync(entry)
    made = true
    mkdirSync(token)
    const before = where.files()
    const refused = start(where, {serial: 'emulator-9999'})
    expect({
      status: await ended(refused),
      stdout: refused.written.stdout,
      stderr: refused.written.stderr,
      files: where.files(),
    }).toEqual({
      status: 1,
      stdout: '',
      stderr: refusal(where.out, stranger.pid),
      files: before,
    })
    stranger.stdin!.end()
    await gone
    expect(await ended(start(where))).toEqual(0)
    expect(existsSync(entry)).toEqual(false)
    made = false
  }, 90_000)
})

async function interruptOnDevice(options: {
  stopAt: 'command' | 'device check log'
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
  lastRunExit = result.status ?? null
  return {calls: result.calls, timing: result.timing}
}

/**
 * A `--import` hook that makes the `thumbjar serve` and `thumbjar prepare` the run starts run the fixture
 * shell in `bin/commands.sh` instead, which records the call and answers the status the test chose. The
 * dispatcher also checks what the run passed each: the page directory to serve, and the out directory.
 * Answers the hook file to import.
 */
function hooks(directory: string) {
  const dispatch = join(directory, 'dispatch.mjs')
  const fixture = join(directory, 'bin/commands.sh')
  writeFileSync(
    dispatch,
    `import {spawnSync} from 'node:child_process'
import {deepStrictEqual} from 'node:assert'
import {join, relative} from 'node:path'
const args=process.argv.slice(2)
const out=join(process.cwd(),'out')
if(args[0]==='serve'){
  // The real server, so the page the run checks answers as it would.
  deepStrictEqual(args[1],join(process.cwd(),'dist'))
  process.argv=[process.argv[0],'serve',args[1],args[3]]
  await import(${JSON.stringify(new URL('../prepare/serve.ts', import.meta.url).href)})
}else{
  const index=args.indexOf('--out-dir')+1
  deepStrictEqual(args[index],out)
  args[index]=relative(process.cwd(),args[index])
  const result = spawnSync('/bin/bash', [${JSON.stringify(fixture)}, 'exec', 'thumbjar', ...args], {stdio: 'inherit'})
  process.exit(result.status ?? 1)
}
`,
  )
  const file = join(directory, 'hooks.mjs')
  writeFileSync(
    file,
    `import {registerHooks} from 'node:module'
registerHooks({load(url,context,next){
  if(url===${JSON.stringify(new URL('../bin.ts', import.meta.url).href)} && ['serve','prepare'].includes(process.argv[2])) return {format:'module',shortCircuit:true,source:${JSON.stringify(`await import(${JSON.stringify(dispatch)})`)}}
  return next(url,context)
}})
`,
  )
  return file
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

/**
 * The tree a run works in: a `bin` for its fake tools, a `dist` holding the pages a run serves, and a
 * `tests` directory, since the command a run starts is usually a test runner over one.
 */
function deviceTree(directory: string) {
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}')
  mkdirSync(join(directory, 'bin'))
  mkdirSync(join(directory, 'tests'))
  mkdirSync(join(directory, 'dist/app'), {recursive: true})
  for (const page of ['index.html', 'app/my page#1.html']) {
    writeFileSync(join(directory, 'dist', page), '<!doctype html>')
  }
}

type FakeDevice = {
  device: Device
  events: string[]
  /**
   * Each stage after the choice, when the device names its `adb`: the `adb` and `helper` its PATH finds, and how its
   * PATH differs from the run's.
   */
  paths: string[]
  /** The directories the stages' PATH had ahead of the run's. */
  shims: string[]
}

/** Appends `records` to `calls.jsonl` and `tests.jsonl` in `out`, as the workers of a command do. */
function writeRecords(
  out: string,
  records: {
    calls?: Array<Record<string, unknown>>
    tests?: Array<Record<string, unknown>>
  },
) {
  for (const [file, lines] of [
    ['calls.jsonl', records.calls],
    ['tests.jsonl', records.tests],
  ] as const) {
    if (lines !== undefined) {
      mkdirSync(out, {recursive: true})
      appendFileSync(
        join(out, file),
        lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
      )
    }
  }
}

/**
 * A directory outside the run's, holding a `valuable.txt` and a `kept` directory with one of its own, as the place a
 * project that keeps its output elsewhere points `out` at. No run may remove any of it.
 */
function keptDirectory() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-kept-')))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  mkdirSync(join(directory, 'kept'))
  for (const file of ['valuable.txt', 'kept/valuable.txt']) {
    writeFileSync(join(directory, file), 'valuable')
  }
  return directory
}

/**
 * A PATH whose `first` and `second` directories each hold a `helper`, and only `second` an `adb`, ahead of the
 * rest of PATH. `sdk` is an Android SDK off PATH whose `platform-tools/adb` is `sdkAdb`, the adb `thumbjar run`
 * finds and gives its stages when `ANDROID_HOME` names it, and which `helper` sits beside.
 */
function pathTools() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-path-')))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  const [first, second, sdk] = ['first', 'second', 'sdk'].map((name) => {
    mkdirSync(join(directory, name))
    return join(directory, name)
  }) as [string, string, string]
  mkdirSync(join(sdk, 'platform-tools'))
  const sdkAdb = join(sdk, 'platform-tools', 'adb')
  for (const file of [
    join(first, 'helper'),
    join(second, 'helper'),
    join(second, 'adb'),
    join(sdk, 'helper'),
    sdkAdb,
  ]) {
    writeFileSync(file, '#!/bin/sh\n')
    chmodSync(file, 0o755)
  }
  return {
    first,
    second,
    sdk,
    sdkAdb,
    path: `${first}:${second}:${process.env.PATH}`,
  }
}

/** The file PATH `path` runs for `name`, with its symlinks resolved. */
function onPath(path: string, name: string) {
  for (const directory of path.split(':')) {
    try {
      const file = realpathSync(join(directory, name))
      if (statSync(file).isFile()) {
        return file
      }
    } catch {}
  }
  return undefined
}

/**
 * A device as `chooseDevice` gives `thumbjar run`: one it boots, which comes up as `emulator-5556` booted at 1700000000,
 * or one already running. Its start, close and every stage after it go to `events`, in order.
 */
function fakeDevice(
  options: {
    boots?: boolean
    error?: string
    startError?: string
    /** The close's verdict, `true` unless given. */
    closes?: boolean
    /** Signals the run's own termination handlers receive while the close runs, before it resolves. */
    signalsDuringClose?: ('SIGINT' | 'SIGTERM')[]
    /** The lines a real boot logs as it happens, which only a run that boots an emulator from cold writes. */
    logsBoot?: boolean
    /** Where the boot says its emulator output goes, `out/emulator.log` unless given. */
    bootLog?: string
    /** The `adb` the device was chosen with. */
    adb?: string
    /** The start spawned an emulator before `startError`, so the close has one to close, as a boot that timed out. */
    spawned?: boolean
    /** What the boot writes to `emulator.log` in out, as the emulator's own output. */
    log?: string
    /** Milliseconds the close takes, as a slow emulator shutdown does. */
    closeMs?: number
    /** What the started device gives every later stage, `ANDROID_SERIAL` unless given. */
    env?: Record<string, string>
    /** What the device calls itself in the lines it logs, the thumbjar emulator unless given. */
    name?: {booted: string; closed: string}
  } = {},
): FakeDevice {
  const events: string[] = []
  const paths: string[] = []
  const shims: string[] = []
  const earlier = new Map(
    (['SIGINT', 'SIGTERM'] as const).map((signal) => [
      signal,
      new Set(process.listeners(signal)),
    ]),
  )
  const boots = options.boots ?? true
  let booted = false
  return {
    events,
    paths,
    shims,
    device: {
      ...(options.adb === undefined ? {} : {adb: options.adb}),
      notes: boots
        ? []
        : ['device: reusing the running thumbjar emulator emulator-5554'],
      ...(options.error === undefined ? {} : {error: options.error}),
      boots,
      reused: !boots,
      start: (out, signal, note) => {
        signal.throwIfAborted()
        events.push('start')
        if (options.log !== undefined) {
          appendFileSync(join(out, 'emulator.log'), options.log)
        }
        if (options.startError !== undefined) {
          booted = options.spawned ?? false
          return Promise.reject(new DeviceError(options.startError))
        }
        if (!boots) {
          return Promise.resolve({env: {ANDROID_SERIAL: 'emulator-5554'}})
        }
        expect(existsSync(out)).toEqual(true)
        booted = true
        if (options.logsBoot) {
          note(
            `device: booting the thumbjar emulator, its output in ${options.bootLog ?? join(out, 'emulator.log')}`,
          )
          note('device: waiting for emulator-5556 to finish booting')
        }
        note(options.name?.booted ?? 'device: emulator-5556 booted in 20s')
        return Promise.resolve({
          env: options.env ?? {ANDROID_SERIAL: 'emulator-5556'},
          booted: 1700000000,
        })
      },
      close: async () => {
        events.push('close')
        if (!booted) {
          return undefined
        }
        for (const signal of options.signalsDuringClose ?? []) {
          const handlers = process
            .listeners(signal)
            .filter((handler) => !earlier.get(signal)!.has(handler))
          expect(handlers.length).toEqual(1)
          handlers[0]!.call(process, signal)
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        if (options.closeMs !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, options.closeMs))
        }
        const closed = options.closes ?? true
        return {
          closed,
          line: closed
            ? (options.name?.closed ??
              'device: closed the thumbjar emulator emulator-5556 (pid 42)')
            : 'DEVICE NOT CLOSED: the thumbjar emulator emulator-5556 (pid 42) is still running',
        }
      },
    },
  }
}

async function controlledRun(
  options: Parameters<typeof thumbjarRunOnFakeDevice>[0] & {
    /** Files written over the device tree's, relative to the working directory. */
    files?: Record<string, string>
    /** Work in a symlink to the run's directory, and pass the page as an absolute path through it. */
    throughSymlink?: boolean
    /** What the fake prep writes to `out/ran-on.json`, as `thumbjar prepare` does from its reads. */
    ranOn?: string
    /** The device the run chooses, as `thumbjar run` would with `boot`, instead of adb's default device. */
    device?: FakeDevice
    /** The iOS backend's own stages, which also make the run an iOS one. */
    iosBackend?: ReturnType<typeof fakeIosBackend>
    form?: 'phone' | 'tablet'
    /** The Gboard layout to prepare, where the keyboard has more than one. */
    layout?: string
    /** Really start the command, instead of recording it and answering `tests`. */
    realCommand?: boolean
    /** Answer the directory the run served and whether it stopped the server. */
    served?: boolean
    /**
     * A page server that listens, and prints its listening line, only after longer than the page check's whole
     * budget (`late`), or that ends with status 0 without ever listening (`exits`).
     */
    server?: 'late' | 'exits'
    /**
     * Run on this page URL, as `--url` gives it, in place of `--page` and `--port`. `PORT` in it is the free port
     * the test took, and `DIR` the run's directory.
     */
    url?: string
    /** The `--server` command for `url`, with `PORT` and `DIR` as in `url`. */
    pageServer?: string
    /** How long the `--server` command gets before its port takes a connection, in seconds. */
    serverStartSeconds?: number
    /**
     * The device a second choice gets, the fresh emulator of a retry, with its prep's status and failure. Without it a
     * second choice fails the test.
     */
    retry?: {
      device: FakeDevice
      prep: number
      prepFailure?: string
      iosBackend?: ReturnType<typeof fakeIosBackend>
      /** The status the retry's command exits with, the first attempt's unless given. */
      tests?: number
      /** The lines the retry's command writes, in place of `records`, so each attempt's are its own. */
      records?: {
        calls?: Array<Record<string, unknown>>
        tests?: Array<Record<string, unknown>>
      }
    }
    /** The lines an earlier run left in `timing.txt`, as a working tree that is not a fresh checkout has them. */
    earlierTiming?: string[]
    /**
     * The records an earlier `thumbjar run` left in out, as a second run of the same command finds them. A run
     * that reads them as its own reports two runs in one verdict.
     */
    earlierRecords?: {
      calls?: Array<Record<string, unknown>>
      tests?: Array<Record<string, unknown>>
    }
    /** Run as if stdout were a terminal, so the run prints its short account instead of every line. */
    tty?: boolean
    /** The run's own deadline, in seconds, for a run nothing holds. */
    runSeconds?: number
    /** What the prep stage writes to its stdout and stderr, as `thumbjar prepare` does. */
    prepOutput?: {stdout?: string; stderr?: string}
    /**
     * A line written straight to stderr while the prep runs, as a Node warning or any other writer of the
     * terminal does: output the run neither sent nor knows about, which must survive the stages around it.
     */
    duringPrep?: string
    /** What the command writes to its stdout and stderr, as Vitest's reporter does. */
    testsOutput?: {stdout?: string; stderr?: string}
    /** The status the screenshot the diagnostics take exits with, `0` unless given. */
    screencap?: number
    /** An error the screenshot the diagnostics take throws instead of running, as an unexpected failure would. */
    diagnosticsError?: string
    /** Fix the clock and the time zone, so every byte the run writes is the same on every machine and run. */
    frozen?: boolean
    /**
     * Each prep writes `boot-logcat.txt` in out, saying which prep it was, as Japanese preparation writes it, and the
     * result lists every file in out with its size, or its text for the prep's file.
     */
    prepFiles?: boolean
    /** Start the real logcat recorder, with the `adb` PATH finds, instead of a stub, and answer its pid. */
    realRecorder?: boolean
    /** Answer the session file the command was given, as `THUMBJAR_SESSION` named it, and its contents. */
    session?: boolean
    /**
     * The lines the command the run starts writes to `calls.jsonl` and `tests.jsonl` while it runs, as its
     * workers do. Without `tests`, it is a command under a runner thumbjar has no adapter for.
     */
    records?: {
      calls?: Array<Record<string, unknown>>
      tests?: Array<Record<string, unknown>>
    }
    /** Answer the `verdict.json` the run wrote and the job summary it printed. */
    reported?: boolean
    /** Answer the port the run served on and its phase lines as written, before the default port is normalised. */
    raw?: boolean
    /** Answer what the page server wrote to `http.log`, or `undefined` when the run wrote none. */
    httpLog?: boolean
  },
  interruption?: {
    /** `retry command` holds the retry's command only, after a first run that went through to its end. */
    stopAt:
      | 'command'
      | 'retry command'
      | 'retry prepare'
      | 'device check log'
      | 'device choice'
      | 'device boot'
      | 'page check'
      | 'page listening'
      | 'server polling'
      | 'retry server polling'
      | 'server startup'
    /** For `server startup`, a file the `--server` command writes once it is running, before it would open its port. */
    readyFile?: string
    /** The signal the run gets once the stage is held, or `none` to hold it until the run's own deadline stops it. */
    signal?: 'SIGTERM' | 'SIGINT' | 'none'
    /** The run's own deadline, in seconds, `RUN_WORST_SECONDS` unless given. */
    runSeconds?: number
  },
) {
  const reached = Promise.withResolvers<void>()
  const failure = Promise.withResolvers<never>()
  let heldStageAborted = false
  let holdingStage = false
  let removeHeldAbort = () => {}
  let running: ReturnType<typeof run> | undefined
  // With `none` the run's own deadline stops it; the cleanup still stops a run left holding with SIGTERM.
  const signal =
    interruption?.signal === undefined || interruption.signal === 'none'
      ? 'SIGTERM'
      : interruption.signal
  const earlierHandlers = new Set(process.listeners(signal))
  // Taken before the run's own `spawnSync` is stubbed.
  const port = options.port ?? freePort()
  const shown = shownPort(options.port, port)
  const real = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-run-')))
  const directory = options.throughSymlink ? `${real}-link` : real
  if (options.throughSymlink) {
    symlinkSync(real, directory)
  }
  const out = join(directory, 'out')
  // Where the run appends the job summary, as GitHub Actions gives it a file to append to.
  const stepSummary = join(directory, 'step-summary.md')
  const calls: string[] = []
  let served: string | undefined
  let serverSignal: AbortSignal | undefined
  let preps = 0
  let choices = 0
  let recorder: number | undefined
  // Each signal sent to the recorder's group, and whether the held stage had been stopped when it was sent.
  const recorderSignals: string[] = []
  // The session file the test stage was given and what it held while that stage ran.
  let sessionFile: string | undefined
  let session: unknown
  // Where the run served the device's turn while the test stage ran, which the session named.
  let turnAddress: string | undefined
  const argv = process.argv
  const exitCode = process.exitCode
  // What the run wrote to each stream, with the `isTTY` the run reads stubbed to the test's. Assigned rather than
  // spied: the check stage spies on `process.stdout.write` itself and restores what it found.
  const streams = {stdout: '', stderr: ''}
  // Both streams in the order they were written, as a terminal interleaves them.
  let printed = ''
  const wasTTY = process.stdout.isTTY
  const writes = (['stdout', 'stderr'] as const).map((name) => ({
    name,
    stream: process[name],
    write: process[name].write,
  }))
  try {
    if (options.frozen) {
      // A fixed clock and time zone, so every byte of the run's output is the same on every machine and run.
      // Only `Date`: the stages' timeouts and the child processes they wait on keep running on real time.
      vi.useFakeTimers({toFake: ['Date']})
      vi.setSystemTime(FROZEN_CLOCK * 1000)
      onTestFinished(() => {
        vi.useRealTimers()
      })
      vi.stubEnv('TZ', 'UTC')
    }
    if (options.reported) {
      // The file GitHub Actions gives a job to append its summary to.
      vi.stubEnv('GITHUB_STEP_SUMMARY', stepSummary)
      onTestFinished(() => {
        vi.unstubAllEnvs()
      })
    }
    if (options.tty !== undefined) {
      process.stdout.isTTY = options.tty
      for (const {name, stream} of writes) {
        stream.write = ((chunk: unknown) => {
          const text = String(chunk)
          streams[name] += text
          printed += text
          return true
        }) as typeof stream.write
      }
    }
    deviceTree(directory)
    for (const [file, source] of Object.entries(options.files ?? {})) {
      writeFileSync(join(directory, file), source)
    }
    if (options.outLink === undefined) {
      mkdirSync(out, {recursive: true})
    } else {
      symlinkSync(options.outLink, out)
    }
    if (options.earlierPhases !== undefined) {
      writeFileSync(
        join(out, 'phases.log'),
        options.earlierPhases
          .map((line) => `PHASE 00:00:00 ${line}\n`)
          .join(''),
      )
    }
    for (const file of options.earlierFiles ?? []) {
      mkdirSync(dirname(join(out, file)), {recursive: true})
      writeFileSync(join(out, file), 'earlier')
    }
    if (options.earlierTiming !== undefined) {
      writeFileSync(
        join(out, 'timing.txt'),
        options.earlierTiming.map((line) => `${line}\n`).join(''),
      )
    }
    if (options.earlierRecords !== undefined) {
      // An earlier invocation's records, and the verdict it built from them, as this run finds them.
      writeRecords(out, options.earlierRecords)
      writeFileSync(
        join(out, 'verdict.json'),
        `${JSON.stringify(
          {
            version: 1,
            thumbjar: packageJson.version,
            counts: {
              'passed': 0,
              'failed': 1,
              'expected failure': 0,
              'inconclusive': 0,
              'device offline': 0,
              'driver fault': 0,
            },
            tests: [
              {
                project: '',
                platform: 'android',
                file: '',
                name: 'OLD FAILURE',
                outcome: 'failed',
                artifacts: [],
              },
            ],
          },
          null,
          2,
        )}\n`,
      )
    }
    for (const name of [
      'THUMBJAR_KEYBOARD',
      'THUMBJAR_PAGE_URL',
      'THUMBJAR_PAGE_PORT',
      'THUMBJAR_BOOTED',
    ]) {
      vi.stubEnv(name, undefined)
    }
    vi.stubEnv('NODE_PATH', '')
    Reflect.get(Module, '_initPaths')()
    vi.spyOn(process, 'cwd').mockReturnValue(directory)
    // Stubs the logcat recorder only, unless it is to run; every other child really runs.
    vi.spyOn(childProcesses, 'spawn').mockImplementation(((
      command: string,
      args: readonly string[],
      settings: childProcesses.SpawnOptions,
    ) => {
      if (args[0] !== processes.entry('run/logcat')) {
        return realSpawn(command, args, settings)
      }
      if (!options.realRecorder) {
        return new childProcesses.ChildProcess()
      }
      const child = realSpawn(command, args, settings)
      recorder = child.pid
      return child
    }) as typeof childProcesses.spawn)
    if (options.realRecorder) {
      const realKill = process.kill.bind(process)
      vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (recorder !== undefined && pid === -recorder) {
          recorderSignals.push(
            `${String(signal)} ${heldStageAborted ? 'after' : 'before'} the stop`,
          )
        }
        return realKill(pid, signal)
      })
    }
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
        expect(settings.env?.THUMBJAR_RUN_CAP).toEqual(undefined)
        expect(settings.env?.THUMBJAR_RUN_CHECK).toEqual(
          processes.entry('run/check'),
        )
        for (const name of [
          'THUMBJAR_KEYBOARD',
          'THUMBJAR_PAGE_URL',
          'THUMBJAR_BOOTED',
        ]) {
          expect(settings.env?.[name]).toEqual(undefined)
        }
        expect(settings.env?.THUMBJAR_PAGE_PORT).toEqual(port)
        const current =
          choices > 1 && options.retry !== undefined
            ? options.retry.device
            : options.device
        if (current !== undefined) {
          const stage =
            args[1] === 'prepare'
              ? 'prepare'
              : command === COMMAND[0]
                ? 'command'
                : command === 'adb'
                  ? `adb ${args[0]}`
                  : 'other'
          current.events.push(
            `${stage} ANDROID_SERIAL=${settings.env?.ANDROID_SERIAL ?? ''}`,
          )
          if (current.device.adb !== undefined) {
            const path = settings.env?.PATH ?? ''
            const original = process.env.PATH ?? ''
            const shim = path.endsWith(`:${original}`)
              ? path.slice(0, -original.length - 1)
              : undefined
            if (shim !== undefined) {
              current.shims.push(shim)
            }
            current.paths.push(
              `${stage} adb=${onPath(path, 'adb')} helper=${onPath(path, 'helper')} ${
                path === original
                  ? 'PATH unchanged'
                  : shim !== undefined &&
                      !shim.includes(':') &&
                      readdirSync(shim).join() === 'adb'
                    ? 'PATH after a directory of adb alone'
                    : `PATH ${path}`
              }`,
            )
          }
        }
        let stdout = ''
        let status = 0
        if (args[0] === processes.entry('run/check')) {
          process.argv = [process.execPath, ...args]
          const output = vi
            .spyOn(process.stdout, 'write')
            .mockImplementation((chunk) => {
              stdout += chunk.toString()
              return true
            })
          try {
            vi.resetModules()
            await import('./check.ts')
          } finally {
            output.mockRestore()
            process.argv = argv
          }
        } else if (command === '/bin/sh' && args[0] === '-c') {
          // The `--server` command, which runs as written, through the shell.
          for (const name of [
            'ANDROID_SERIAL',
            'THUMBJAR_IOS_UDID',
            'THUMBJAR_IOS_VERSION',
          ]) {
            expect(settings.env?.[name]).toEqual(process.env[name])
          }
          served = args[1]!
            .replaceAll(directory, 'DIR')
            .replaceAll(port, 'PORT')
          serverSignal = settings.signal
          if (
            interruption?.stopAt === 'server polling' ||
            (interruption?.stopAt === 'retry server polling' && choices > 1)
          ) {
            // The stop arrives while the run polls the live server for its page, once the server has said it started.
            settings.signal?.addEventListener(
              'abort',
              () => {
                heldStageAborted = true
                holdingStage = false
              },
              {once: true},
            )
            const logFile = join(out, 'http.log')
            void vi
              .waitFor(() =>
                expect(readFileSync(logFile, 'utf8')).not.toEqual(''),
              )
              .then(() => {
                holdingStage = true
                reached.resolve()
              })
              .catch((error: unknown) => failure.reject(error))
          }
          if (interruption?.stopAt === 'server startup') {
            // The stop arrives while the run waits for a command that has started but not opened its port, which its file shows.
            settings.signal?.addEventListener(
              'abort',
              () => {
                heldStageAborted = true
                holdingStage = false
              },
              {once: true},
            )
            const readyFile = interruption.readyFile!
            void vi
              .waitFor(() =>
                expect(readFileSync(readyFile, 'utf8')).toMatch(/\n$/),
              )
              .then(() => {
                holdingStage = true
                reached.resolve()
              })
              .catch((error: unknown) => failure.reject(error))
          }
          return realExecute(command, args, settings)
        } else if (args[1] === 'serve') {
          expect([args[0], ...args.slice(3)]).toEqual([
            processes.entry('bin'),
            '--port',
            port,
          ])
          served = relative(directory, args[2]!)
          serverSignal = settings.signal
          if (options.server === 'exits') {
            return {status: 0, stdout: '', stderr: ''}
          }
          if (options.server === 'late') {
            // Longer than the six attempts and the pauses between them, which a refused connection spends.
            await new Promise((resolve) => setTimeout(resolve, 7_000))
            settings.signal?.throwIfAborted()
            const late = createServer((_request, response) => response.end())
            await new Promise<void>((listening) =>
              late.listen(Number(port), '127.0.0.1', listening),
            )
            settings.stdout?.(
              Buffer.from(
                `Serving HTTP on 127.0.0.1 port ${port} (http://localhost:${port}/) ...\n`,
              ),
            )
            return await new Promise((resolve) => {
              settings.signal?.addEventListener(
                'abort',
                () => {
                  late.close()
                  late.closeAllConnections()
                  resolve({status: 0, stdout: '', stderr: ''})
                },
                {once: true},
              )
            })
          }
          if (interruption?.stopAt === 'page listening') {
            // A server that has not listened yet, so the stop arrives while the run waits for its listening line.
            holdingStage = true
            reached.resolve()
            return await new Promise((resolve) => {
              settings.signal?.addEventListener(
                'abort',
                () => {
                  heldStageAborted = true
                  holdingStage = false
                  resolve({status: 0, stdout: '', stderr: ''})
                },
                {once: true},
              )
            })
          }
          if (interruption?.stopAt === 'page check') {
            // A server that takes the page's request and never answers it, so the stop arrives during the check.
            const held = createServer(() => {
              holdingStage = true
              reached.resolve()
            })
            await new Promise<void>((listening) =>
              held.listen(Number(port), '127.0.0.1', listening),
            )
            settings.stdout?.(
              Buffer.from(
                `Serving HTTP on 127.0.0.1 port ${port} (http://localhost:${port}/) ...\n`,
              ),
            )
            return await new Promise((resolve) => {
              settings.signal?.addEventListener(
                'abort',
                () => {
                  heldStageAborted = true
                  holdingStage = false
                  held.close()
                  held.closeAllConnections()
                  resolve({status: 0, stdout: '', stderr: ''})
                },
                {once: true},
              )
            })
          }
          // The real server, so the page the run checks answers as it would.
          return realExecute(command, args, settings)
        } else if (args[1] === 'prepare') {
          preps += 1
          const attempt =
            preps > 1 && options.retry !== undefined ? options.retry : options
          expect(args[args.indexOf('--out-dir') + 1]).toEqual(out)
          calls.push(
            `pnpm exec thumbjar ${shown(args.slice(1).join(' '))
              .replace(out, 'out')
              .replace(
                / --booted (?!1700000000( --reused)?$)\d+( --reused)?$/,
                ' --booted BOOTED$2',
              )}`,
          )
          if (options.prepFiles) {
            writeFileSync(join(out, 'boot-logcat.txt'), `prep ${preps}\n`)
          }
          if (options.ranOn !== undefined) {
            writeFileSync(join(out, 'ran-on.json'), options.ranOn)
          }
          if (attempt.prepFailure !== undefined) {
            appendFileSync(
              join(out, 'phases.log'),
              `PHASE 00:00:00 PREP FAILED: ${attempt.prepFailure}\n`,
            )
          }
          if (options.prepOutput?.stdout !== undefined) {
            settings.stdout?.(Buffer.from(options.prepOutput.stdout))
          }
          if (options.prepOutput?.stderr !== undefined) {
            settings.stderr?.(Buffer.from(options.prepOutput.stderr))
          }
          if (options.duringPrep !== undefined) {
            process.stderr.write(`${options.duringPrep}\n`)
          }
          status = attempt.prep
        } else if (command === 'adb') {
          calls.push(`adb ${args.join(' ')}`)
          if (args[0] === 'exec-out') {
            if (options.diagnosticsError !== undefined) {
              throw new Error(options.diagnosticsError)
            }
            status = options.screencap ?? 0
          }
        } else if (options.realCommand) {
          return realExecute(command, args, settings)
        } else {
          calls.push(
            `command ${[command, ...args].join(' ').replaceAll(`${directory}/`, '')}${
              // What the started device told the command, for a device that names itself in the environment.
              settings.env?.THUMBJAR_IOS_UDID === undefined
                ? ''
                : ` THUMBJAR_IOS_UDID=${settings.env.THUMBJAR_IOS_UDID} THUMBJAR_IOS_VERSION=${settings.env.THUMBJAR_IOS_VERSION}`
            }`,
          )
          if (options.session) {
            // Read while the command runs, as a worker reads it, not after the run cleaned up. The out
            // directory it names is this run's temporary one, so it reads as `<out>`.
            sessionFile = settings.env?.THUMBJAR_SESSION
            session =
              sessionFile !== undefined && existsSync(sessionFile)
                ? (JSON.parse(
                    shown(readFileSync(sessionFile, 'utf8')).replaceAll(
                      realpathSync(out),
                      '<out>',
                    ),
                  ) as unknown)
                : undefined
            if (session !== null && typeof session === 'object') {
              // Both are a run's own: a value per writing of the file and a port the kernel picked.
              const written = session as {id?: string; turnAddress?: string}
              turnAddress = written.turnAddress
              if (written.id !== undefined) {
                written.id = '<id>'
              }
              if (written.turnAddress !== undefined) {
                written.turnAddress = '<turn>'
              }
            }
          }
          // The lines the command's workers write while it runs, which the run reads once it exits. The
          // retry's command writes its own where the test gave it some, as a second attempt's workers do.
          const written =
            choices > 1 && options.retry?.records !== undefined
              ? options.retry.records
              : options.records
          if (written !== undefined) {
            writeRecords(out, written)
          }
          if (choices === 1) {
            for (const [name, target] of Object.entries(
              options.leavesLinks ?? {},
            )) {
              symlinkSync(target, join(out, name))
            }
          }
          if (options.testsOutput?.stdout !== undefined) {
            settings.stdout?.(Buffer.from(options.testsOutput.stdout))
          }
          if (options.testsOutput?.stderr !== undefined) {
            settings.stderr?.(Buffer.from(options.testsOutput.stderr))
          }
          status =
            choices > 1 && options.retry?.tests !== undefined
              ? options.retry.tests
              : options.tests
          if (interruption !== undefined && settings.signal === undefined) {
            const error = new Error(
              'the command execute did not receive the run abort signal',
            )
            error.name = 'MissingCommandAbortSignal'
            failure.reject(error)
            throw error
          }
        }
        if (
          interruption !== undefined &&
          (interruption.stopAt === 'device check log'
            ? args[0] === processes.entry('run/check')
            : interruption.stopAt === 'retry command'
              ? command === COMMAND[0] && choices > 1
              : interruption.stopAt === 'retry prepare'
                ? args[1] === 'prepare' && choices > 1
                : interruption.stopAt === 'page check' ||
                    interruption.stopAt === 'page listening' ||
                    interruption.stopAt === 'server polling' ||
                    interruption.stopAt === 'server startup' ||
                    interruption.stopAt === 'retry server polling'
                  ? false
                  : command !== 'adb' &&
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
    /** The device the run is given, whichever backend asked for it, and what a held choice does instead. */
    const chosen = (settings: {boot: boolean; signal: AbortSignal}) => {
      expect(settings.boot).toEqual(true)
      choices += 1
      if (choices > 1) {
        if (options.retry === undefined) {
          throw new Error('the run chose a device a second time')
        }
        return Promise.resolve(options.retry.device.device)
      }
      const hold = () =>
        new Promise<never>((_resolve, reject) => {
          const abort = () => {
            heldStageAborted = true
            holdingStage = false
            reject(settings.signal.reason)
          }
          settings.signal.addEventListener('abort', abort, {
            once: true,
          })
          removeHeldAbort = () =>
            settings.signal.removeEventListener('abort', abort)
          holdingStage = true
          reached.resolve()
        })
      if (interruption?.stopAt === 'device choice') {
        return hold()
      }
      const device = options.device!.device
      if (interruption?.stopAt === 'device boot') {
        return Promise.resolve<Device>({
          ...device,
          start: async (out, signal, note) => {
            note('device: booting')
            await device.start(out, signal, () => {})
            return hold()
          },
        })
      }
      return Promise.resolve(device)
    }

    const page = options.page ?? 'dist/index.html'
    const filled = (text: string) =>
      text.replaceAll('PORT', port).replaceAll('DIR', directory)
    running = run(
      {
        ...(options.iosBackend === undefined
          ? {device: 'android' as const}
          : {
              device: 'ios' as const,
              ...(options.form ? {form: options.form} : {}),
            }),
        keyboard: options.keyboard ?? 'en-US',
        ...(options.layout === undefined ? {} : {layout: options.layout}),
        ...(options.url === undefined
          ? {page: join(options.throughSymlink ? directory : real, page), port}
          : {
              url: filled(options.url),
              ...(options.pageServer === undefined
                ? {}
                : {server: filled(options.pageServer)}),
            }),
        command: (options.command ?? COMMAND) as [string, ...string[]],
      },
      {
        ...(options.serverStartSeconds === undefined
          ? {}
          : {serverStartSeconds: options.serverStartSeconds}),
        ...((interruption?.runSeconds ?? options.runSeconds) === undefined
          ? {}
          : {runSeconds: interruption?.runSeconds ?? options.runSeconds}),
        ...(options.device === undefined
          ? {}
          : {
              boot: true,
              backends: {
                ...(options.iosBackend === undefined
                  ? {}
                  : {
                      ios: {
                        ...options.iosBackend.backend,
                        // The device the stages run on is the test's fake; the backend's own choice is only recorded.
                        choose: async (settings) => {
                          await options.iosBackend!.backend.choose(settings)
                          return chosen(settings)
                        },
                        prepare: (context) =>
                          (choices > 1 && options.retry?.iosBackend
                            ? options.retry.iosBackend
                            : options.iosBackend!
                          ).backend.prepare(context),
                        check: (context) =>
                          (choices > 1 && options.retry?.iosBackend
                            ? options.retry.iosBackend
                            : options.iosBackend!
                          ).backend.check(context),
                        diagnostics: (context, signal, tests) =>
                          (choices > 1 && options.retry?.iosBackend
                            ? options.retry.iosBackend
                            : options.iosBackend!
                          ).backend.diagnostics(context, signal, tests),
                      },
                    }),
                android: {choose: chosen},
              },
            }),
      },
    )

    if (interruption !== undefined) {
      await Promise.race([
        reached.promise,
        failure.promise,
        running.then(() => {
          throw new Error('run finished before reaching the held stage')
        }),
      ])
      if (interruption.signal === 'none') {
        await vi.waitFor(() => expect(heldStageAborted).toEqual(true), {
          timeout: ((interruption.runSeconds ?? 0) + 5) * 1000,
        })
      } else {
        const handlers = process
          .listeners(signal)
          .filter((handler) => !earlierHandlers.has(handler))
        expect(handlers.length).toEqual(1)
        handlers[0]!.call(process, signal)
        expect(heldStageAborted).toEqual(true)
      }
    }
    // A run that was made to throw reports what reached its caller, unchanged, instead of a status.
    let thrown: string | undefined
    const status =
      options.diagnosticsError === undefined
        ? await running
        : await running.then(
            (value) => value,
            (error: unknown) => {
              thrown = String(error)
              return undefined
            },
          )
    for (const backend of [options.iosBackend, options.retry?.iosBackend]) {
      backend?.stages.splice(0, Infinity, ...backend.stages.map(shown))
    }
    return {
      status,
      ...(options.raw
        ? {
            // The port the run served on and its phase lines before the default port is written over it.
            port,
            rawPhases: (existsSync(join(out, 'phases.log'))
              ? readFileSync(join(out, 'phases.log'), 'utf8')
              : ''
            )
              .trimEnd()
              .split('\n')
              .map((line) => line.replace(/^PHASE \d\d:\d\d:\d\d /, '')),
          }
        : {}),
      ...(options.realRecorder ? {recorder, recorderSignals} : {}),
      ...(options.httpLog
        ? {
            httpLog: existsSync(join(out, 'http.log'))
              ? readFileSync(join(out, 'http.log'), 'utf8')
              : undefined,
            firstHttpLog: existsSync(join(out, 'attempt-1', 'http.log'))
              ? readFileSync(join(out, 'attempt-1', 'http.log'), 'utf8')
              : undefined,
          }
        : {}),
      ...(options.session
        ? {
            // Relative to out, so the answer says where in the out directory the run put it.
            sessionFile:
              sessionFile === undefined
                ? undefined
                : relative(out, sessionFile),
            session,
            turnAddress,
          }
        : {}),
      ...(options.reported
        ? {
            verdict: existsSync(join(out, 'verdict.json'))
              ? (JSON.parse(
                  readFileSync(join(out, 'verdict.json'), 'utf8'),
                ) as unknown)
              : undefined,
            summary: existsSync(stepSummary)
              ? readFileSync(stepSummary, 'utf8')
              : undefined,
          }
        : {}),
      ...(options.earlierFiles === undefined
        ? {}
        : {
            earlier: options.earlierFiles.filter((file) =>
              existsSync(join(out, file)),
            ),
          }),
      ...(options.diagnosticsError === undefined ? {} : {thrown}),
      ...(options.realCommand
        ? {
            // The first line the command wrote, or the run's own line about a command it could not start.
            commandReason: readFileSync(join(out, 'vitest.log'), 'utf8')
              .split('\n')[0]
              ?.replace(/^Unable to start \S+: /, ''),
            diagnostics: existsSync(join(out, 'final.png')),
          }
        : {}),
      ...(options.served === true
        ? {served, serverStopped: serverSignal?.aborted}
        : {}),
      calls,
      ...(options.tty === undefined
        ? {}
        : {
            // The checklist's colours are asserted on their own, in `bytes`; every other test reads the words,
            // which a reader with NO_COLOR sees too.
            printed: printed
              .replaceAll(ANSI, '')
              .trimEnd()
              .split('\n')
              .map((line) =>
                shown(line)
                  .replace(/^PHASE \d\d:\d\d:\d\d /, 'PHASE ')
                  .replace(/^(BOOTED|DONE) at \d+$/, '$1')
                  .replaceAll(directory, '<dir>'),
              ),
            prepareLog: existsSync(join(out, 'prepare.log'))
              ? readFileSync(join(out, 'prepare.log'), 'utf8')
              : undefined,
            // Each stream byte for byte, the directory apart, with nothing trimmed or normalised: the frozen
            // clock and time zone make the rest of it the same on every machine and run.
            bytes: Object.fromEntries(
              Object.entries(streams).map(([name, text]) => [
                name,
                text.replaceAll(directory, '<dir>'),
              ]),
            ) as typeof streams,
          }),
      ...(options.prepFiles
        ? {
            files: Object.fromEntries(
              readdirSync(out, {recursive: true, withFileTypes: true})
                .filter((entry) => entry.isFile())
                .map((entry) => {
                  const file = join(entry.parentPath, entry.name)
                  return [
                    relative(out, file),
                    entry.name === 'boot-logcat.txt'
                      ? readFileSync(file, 'utf8')
                      : 'file',
                  ]
                })
                .sort(([a], [b]) => a!.localeCompare(b!)),
            ),
          }
        : {}),
      ...(options.retry === undefined || !existsSync(join(out, 'emulator.log'))
        ? {}
        : {emulatorLog: readFileSync(join(out, 'emulator.log'), 'utf8')}),
      ...(options.device === undefined
        ? {}
        : {
            events: [
              ...options.device.events,
              ...(options.retry === undefined
                ? []
                : ['retry device:', ...options.retry.device.events]),
            ].filter(
              (event) =>
                !event.startsWith('other') && !event.startsWith('config'),
            ),
          }),
      phases: (existsSync(join(out, 'phases.log'))
        ? readFileSync(join(out, 'phases.log'), 'utf8')
        : ''
      )
        .trimEnd()
        .split('\n')
        .map((line) =>
          shown(line)
            .replace(/^PHASE \d\d:\d\d:\d\d /, '')
            .replaceAll(directory, '<dir>'),
        ),
      timing: !existsSync(join(out, 'timing.txt'))
        ? []
        : readFileSync(join(out, 'timing.txt'), 'utf8')
            .trimEnd()
            .split('\n')
            .map((line) =>
              line === 'BOOTED at 1700000000'
                ? line
                : line.replace(/ at \d+$/, ''),
            ),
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
    if (options.tty !== undefined) {
      process.stdout.isTTY = wasTTY
      for (const {stream, write} of writes) {
        stream.write = write
      }
    }
    if (options.frozen) {
      vi.useRealTimers()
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

/**
 * A port nothing listens on, for the page server a run starts, so it never meets another suite's server on the
 * default one.
 */
function freePort(): string {
  return childProcesses
    .spawnSync(
      process.execPath,
      [
        '-e',
        "const server=require('node:net').createServer().listen(0,'127.0.0.1',()=>{process.stdout.write(String(server.address().port));server.close()})",
      ],
      {encoding: 'utf8'},
    )
    .stdout.trim()
}

/**
 * Writes the free port a run was given as the default one in `text`, so a run the test gave no port reads as
 * one on 8765.
 */
function shownPort(given: string | undefined, port: string) {
  return (text: string) =>
    given === undefined
      ? text.replaceAll(`localhost:${port}/`, 'localhost:8765/')
      : text
}

/** Whether something is listening at `address`, as a worker reaching for the device's turn would find. */
async function answers(address: string | undefined): Promise<boolean> {
  if (address === undefined) {
    return false
  }
  const separator = address.lastIndexOf(':')
  return await new Promise<boolean>((resolve) => {
    const socket = createConnection({
      host: address.slice(0, separator),
      port: Number(address.slice(separator + 1)),
    })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}
