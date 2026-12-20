import {execFile} from 'node:child_process'
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {expect, onTestFinished, test, vi} from 'vitest'
import {driverRuns, taskCallIds} from './driver.ts'
import {writeKeyMap} from './key-map.ts'
import {
  driveChain,
  flushCalls,
  openJar,
  UnsupportedStepsError,
  type OpenJarOptions,
} from './open-jar.ts'
import {appendTest, readCalls, RECORD_VERSION, TESTS_FILE} from './records.ts'
import {writeReport} from './run/report.ts'
import {
  SESSION_VERSION,
  writeSession,
  type Session,
  type SessionFields,
} from './session.ts'

const run = promisify(execFile)

// Each read of the key map a session names, and the map each call was handed, so a test can see which
// preparation's map a call would type from without a device to type on.
const observed = vi.hoisted(() => ({
  reads: [] as string[],
  watching: false,
  handed: [] as Array<{map: unknown; resolved: unknown}>,
}))
vi.mock(import('./key-map.ts'), async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    readKeyMap: (file: string) => {
      observed.reads.push(file)
      return original.readKeyMap(file)
    },
  }
})
// A call stops at the driver while `observed.handed` is watching, so a test reads what the core resolved
// from the session without a device to drive it on. Every other test drives the real one.
vi.mock(import('./driver.ts'), async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    driveSteps: (
      ...args: Parameters<typeof original.driveSteps>
    ): ReturnType<typeof original.driveSteps> => {
      if (observed.watching) {
        observed.handed.push({map: args[3], resolved: args[2]})
        return Promise.reject(new Error('the call stopped at the driver'))
      }
      return original.driveSteps(...args)
    },
  }
})

function workspace() {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-open-'))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  return directory
}

/** A session file as `thumbjar run` writes one, with `fields` written over it. */
function session(
  directory: string,
  fields: Partial<SessionFields> = {},
): string {
  const file = join(directory, 'thumbjar-session.json')
  writeSession(file, {
    device: 'android',
    keyboard: 'en-US',
    pageUrl: 'http://localhost:8765/editor.html',
    out: directory,
    keyMapFile: join(directory, 'thumbjar-keys.json'),
    ...fields,
  })
  return file
}

/** The session in `file`, as it was written. */
function sessionIn(file: string): Session {
  return JSON.parse(readFileSync(file, 'utf8')) as Session
}

const STARTED_BY_RUN =
  'Start the command with `thumbjar run`, which prepares the device and names its session in THUMBJAR_SESSION.'

test('without THUMBJAR_SESSION it says to start the command with thumbjar run', async () => {
  vi.stubEnv('THUMBJAR_SESSION', undefined)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  await expect(openJar().thumb.enter().run()).rejects.toThrow(STARTED_BY_RUN)
})

test('says the same for a session file that is not there', async () => {
  const directory = workspace()
  vi.stubEnv('THUMBJAR_SESSION', join(directory, 'thumbjar-session.json'))
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  await expect(openJar().thumb.enter().run()).rejects.toThrow(STARTED_BY_RUN)
})

test('refuses a session file whose version it does not know', async () => {
  const directory = workspace()
  const file = session(directory)
  writeFileSync(file, JSON.stringify({version: SESSION_VERSION + 1}))
  vi.stubEnv('THUMBJAR_SESSION', file)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  await expect(openJar().thumb.enter().run()).rejects.toThrow(STARTED_BY_RUN)
})

test('rejects a step the keyboard cannot drive with the note Vitest skips on', async () => {
  const directory = workspace()
  vi.stubEnv('THUMBJAR_SESSION', session(directory))
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  const failure = await openJar()
    .thumb.keys('kyou')
    .pick('今日')
    .run()
    .then(
      () => undefined,
      (error: unknown) => error,
    )

  expect({
    unsupported: failure instanceof UnsupportedStepsError,
    note: (failure as UnsupportedStepsError).note,
  }).toEqual({
    unsupported: true,
    note: "Gboard cannot drive step 1 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
  })
})

test('aborts the call with the reason the signal carries, before it touches the device', async () => {
  const directory = workspace()
  vi.stubEnv('THUMBJAR_SESSION', session(directory))
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const give = new AbortController()
  give.abort(new Error('the test timed out'))

  await expect(
    openJar({signal: give.signal}).thumb.enter().run(),
  ).rejects.toThrow('the test timed out')
})

test('writes one line for a call a flush already wrote, however it then settles', async () => {
  const directory = workspace()
  vi.stubEnv('THUMBJAR_SESSION', session(directory))
  onTestFinished(() => {
    vi.unstubAllEnvs()
    // The call of this test is written by then, but a flush here keeps a failure from owing a line to
    // the next test in this file.
    flushCalls()
  })
  const give = new AbortController()
  give.abort(new Error('the test timed out'))

  // The adapter's flush, while the call is still in flight, as it runs at the top of `afterAll`.
  const call = openJar({name: 'a flushed call', signal: give.signal})
    .thumb.enter()
    .run()
  const flushed = flushCalls()
  await call.catch(() => undefined)

  const calls = readCalls(directory)
  expect({
    flushed,
    lines: calls.length,
    names: calls.map((record) => record.name),
  }).toEqual({flushed: 1, lines: 1, names: ['a flushed call']})
})

test('records the state and the fault of a call that failed before the driver made its record', async () => {
  const directory = workspace()
  // iOS checks the signal after its own imports and before the driver records the call, so an abort
  // here never reaches a `DriverRun`.
  vi.stubEnv(
    'THUMBJAR_SESSION',
    session(directory, {device: 'ios', form: 'phone'}),
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const give = new AbortController()
  give.abort(new Error('the test timed out'))

  await expect(
    openJar({name: 'a call before the driver', signal: give.signal})
      .thumb.enter()
      .run(),
  ).rejects.toThrow('the test timed out')

  const [record] = readCalls(directory)
  expect({
    name: record?.name,
    outcome: record?.outcome,
    state: record?.state,
    note: record?.note,
    fault: record?.fault,
    // What `thumbjar run` then makes of it, which reads the state, not the outcome.
    entry: writeReport({out: directory, status: 1}) === undefined,
    reported: (
      JSON.parse(readFileSync(join(directory, 'verdict.json'), 'utf8')) as {
        tests: Array<{outcome?: string; reason?: string}>
      }
    ).tests[0],
  }).toEqual({
    name: 'a call before the driver',
    outcome: 'driver fault',
    state: 'aborted',
    note: 'the test timed out',
    fault: 'the test timed out',
    entry: false,
    reported: {
      project: '',
      platform: 'ios',
      file: '',
      name: 'a call before the driver',
      outcome: 'driver fault',
      reason: 'the test timed out',
      artifacts: [],
    },
  })
  // The iOS path loads webdriverio before it reaches the signal check.
}, 30_000)

test('records a malformed step as a failed call of the case, not a fault of the driver', async () => {
  const directory = workspace()
  vi.stubEnv('THUMBJAR_SESSION', session(directory))
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  await expect(
    openJar({name: 'a case with a malformed step'}).thumb.backspace(0).run(),
  ).rejects.toThrow(
    'Malformed step 1 (backspace): `times` is 0, not a positive integer',
  )

  const [record] = readCalls(directory)
  expect({
    lines: readCalls(directory).length,
    name: record?.name,
    outcome: record?.outcome,
    // A mistake in the case never reached the driver, so it has no state of the driver's, as a case the
    // keyboard cannot drive has none.
    state: record?.state,
    note: record?.note,
    fault: record?.fault,
  }).toEqual({
    lines: 1,
    name: 'a case with a malformed step',
    outcome: 'failed',
    state: undefined,
    note: 'Malformed step 1 (backspace): `times` is 0, not a positive integer',
    fault: undefined,
  })
})

test('reports the call of a run whose tests file holds no record a worker finished', async () => {
  const directory = workspace()
  vi.stubEnv('THUMBJAR_SESSION', session(directory))
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const give = new AbortController()
  give.abort(new Error('the test timed out'))

  await expect(
    openJar({name: 'a call of a killed worker', signal: give.signal})
      .thumb.enter()
      .run(),
  ).rejects.toThrow('the test timed out')
  // The adapter's one test record, which the worker was killed in the middle of writing.
  appendFileSync(join(directory, TESTS_FILE), '{"version":1,"name":"torn')

  const summary = writeReport({out: directory, status: 1})

  expect({
    reported: summary !== undefined,
    tests: (
      JSON.parse(readFileSync(join(directory, 'verdict.json'), 'utf8')) as {
        tests: Array<{name: string; outcome?: string}>
      }
    ).tests.map(({name, outcome}) => ({name, outcome})),
  }).toEqual({
    reported: true,
    tests: [
      {name: 'a call of a killed worker', outcome: 'driver fault'},
      {name: 'the command the run started', outcome: 'failed'},
    ],
  })
})

test('writes one line for a call the driver tracked, under the id its test claimed it by', async () => {
  const directory = workspace()
  // A file where the project's artifact directory goes, so claiming the call's own directory throws.
  writeFileSync(join(directory, 'en-US'), '')
  vi.stubEnv('THUMBJAR_SESSION', session(directory))
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const task = {name: 'a call whose claim failed'}
  const tracked = driverRuns.length

  await expect(driveChain({task}).chain.thumb.enter().run()).rejects.toThrow()

  const [record] = readCalls(directory)
  expect({
    tracked: driverRuns.length - tracked,
    lines: readCalls(directory).length,
    claimed: taskCallIds(task),
    id: record?.id,
    name: record?.name,
    outcome: record?.outcome,
  }).toEqual({
    tracked: 1,
    lines: 1,
    claimed: [record?.id],
    id: record?.id,
    name: 'a call whose claim failed',
    outcome: 'driver fault',
  })
})

test('claims every call its test made, so the call that ended the test decides its verdict', async () => {
  const directory = workspace()
  // A file where the project's artifact directory goes, so the first call fails claiming its own, after
  // the driver recorded it.
  writeFileSync(join(directory, 'en-US'), '')
  // iOS checks the signal between its own imports and the driver's record, so the second call ends
  // without a `DriverRun` of its own.
  vi.stubEnv(
    'THUMBJAR_SESSION',
    session(directory, {device: 'ios', form: 'phone'}),
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  // The runner's own test object, which both calls are made for, as two chains of one test are.
  const task = {name: 'a test with two calls'}
  const timedOut = new AbortController()

  await expect(driveChain({task}).chain.thumb.enter().run()).rejects.toThrow(
    'ENOTDIR',
  )
  timedOut.abort(new Error('the test timed out'))
  await expect(
    driveChain({task, signal: timedOut.signal}).chain.thumb.enter().run(),
  ).rejects.toThrow('the test timed out')
  // The record a runner's adapter writes once the test's file ended, naming the calls of the test.
  appendTest(directory, {
    version: RECORD_VERSION,
    project: '',
    platform: 'ios',
    file: 'editor.test.ts',
    root: directory,
    name: task.name,
    state: 'failed',
    errorMessage: 'the test timed out',
    calls: taskCallIds(task),
  })
  writeReport({out: directory, status: 1})

  const calls = readCalls(directory)
  expect({
    calls: calls.map(({state, note}) => ({
      state,
      // Without the path of this test's own out directory.
      note: note?.split(',')[0],
    })),
    // Every call of the test, in the order they were made, and none of another test's.
    claimed: taskCallIds(task).map((id) =>
      calls.findIndex((call) => call.id === id),
    ),
    // What `thumbjar run` then makes of the test: the ending its last call came to, not an earlier one's.
    reported: (
      JSON.parse(readFileSync(join(directory, 'verdict.json'), 'utf8')) as {
        tests: Array<{outcome?: string; reason?: string}>
      }
    ).tests[0],
  }).toEqual({
    calls: [
      {state: 'faulted', note: 'Error: ENOTDIR: not a directory'},
      {state: 'aborted', note: 'the test timed out'},
    ],
    claimed: [0, 1],
    reported: {
      project: '',
      platform: 'ios',
      file: 'editor.test.ts',
      name: 'a test with two calls',
      outcome: 'driver fault',
      reason: 'the test timed out',
      artifacts: [],
    },
  })
}, 30_000)

test('reports a run nobody awaited that fails, so it is never lost without a runner to catch it', async () => {
  const directory = workspace()
  // Node alone, with no runner's adapter to report the run: an unawaited run that rejects has nowhere to
  // go but the process's own unhandled rejection. The entry prints what reached it, or that nothing did.
  const entry = join(directory, 'unawaited.mjs')
  writeFileSync(
    entry,
    `import {openJar} from ${JSON.stringify(fileURLToPath(new URL('./open-jar.ts', import.meta.url)))}
process.on('unhandledRejection', (error) => {
  process.stdout.write('reported: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(0)
})
openJar().thumb.enter().run()
setTimeout(() => {
  process.stdout.write('nothing reported')
}, 2000)
`,
  )
  // Without a session a run rejects at once, which is the case a runner's adapter is not there to catch.
  const environment = {...process.env}
  delete environment.THUMBJAR_SESSION

  const {stdout} = await run(process.execPath, [entry], {env: environment})

  expect(stdout).toEqual(
    `reported: thumbjar has no device session (THUMBJAR_SESSION is not set). ${STARTED_BY_RUN}`,
  )
}, 30_000)

test('imports no test runner anywhere in its module graph, so the core runs under any of them', async () => {
  const directory = workspace()
  // Refuses to resolve Vitest, so any `vitest` import under `openJar`, however deep, fails the load and
  // names itself. Node alone loads the module, with no Vitest and no runner of any kind around it.
  const hooks = join(directory, 'hooks.mjs')
  writeFileSync(
    hooks,
    `import {registerHooks} from 'node:module'
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'vitest' || specifier.startsWith('vitest/')) {
      throw new Error('imported ' + specifier + ' from ' + context.parentURL)
    }
    return next(specifier, context)
  },
})
`,
  )
  const entry = join(directory, 'entry.mjs')
  writeFileSync(
    entry,
    `import {openJar, UnsupportedStepsError} from ${JSON.stringify(fileURLToPath(new URL('./open-jar.ts', import.meta.url)))}
process.stdout.write([typeof openJar, typeof UnsupportedStepsError].join(' '))
`,
  )

  const {stdout} = await run(process.execPath, ['--import', hooks, entry])

  expect(stdout).toEqual('function function')
}, 30_000)

test('reads the key map again when a new session replaces the old one at the same paths', async () => {
  const directory = workspace()
  const file = session(directory)
  const keyMapFile = join(directory, 'thumbjar-keys.json')
  vi.stubEnv('THUMBJAR_SESSION', file)
  observed.reads.length = 0
  observed.handed.length = 0
  observed.watching = true
  onTestFinished(() => {
    vi.unstubAllEnvs()
    observed.reads.length = 0
    observed.handed.length = 0
    observed.watching = false
  })
  const named = (page: string) =>
    writeKeyMap(keyMapFile, {
      keyboard: 'en-US',
      layout: 'default',
      pages: [{id: page, name: page, keys: []}],
    })
  const typed = () =>
    openJar()
      .thumb.enter()
      .run()
      .catch(() => undefined)
  named('the first preparation')
  await typed()
  const firstReads = observed.reads.length
  // The same session: the map the preparation walked stands, and the file is not read again.
  named('a map the driver emptied')
  await typed()
  const cachedReads = observed.reads.length
  // A new `thumbjar run` over the same out directory: another preparation, whose map this reads.
  session(directory)
  named('the second preparation')

  await typed()

  expect({
    firstReads,
    cachedReads,
    reads: observed.reads.length,
    pages: observed.handed.map(
      ({map}) => (map as {pages: Array<{id: string}>}).pages[0]?.id,
    ),
  }).toEqual({
    firstReads: 1,
    cachedReads: 1,
    reads: 2,
    pages: [
      'the first preparation',
      'the first preparation',
      'the second preparation',
    ],
  })
})

test('takes only a signal and a name, so nothing of a runner reaches the device through it', () => {
  const options: OpenJarOptions = {
    signal: new AbortController().signal,
    name: 'a test',
  }

  expect(Object.keys(options).sort()).toEqual(['name', 'signal'])
  // @ts-expect-error the runner's own test object is not a consumer's to pass
  expect(() => openJar({task: {name: 'a test'}})).not.toThrow()
  // @ts-expect-error a runner's skip replaces the error the chain rejects with, which no consumer does
  expect(() => openJar({skip: () => undefined})).not.toThrow()
})

test('refuses a session whose device identity is written empty, rather than driving another device', async () => {
  const directory = workspace()
  const file = session(directory)
  const written = sessionIn(file)
  for (const empty of [
    {serial: ''},
    {udid: ''},
    {iosVersion: ''},
    {appiumUrl: ''},
    {turnAddress: ''},
    {keyboard: ''},
    {out: ''},
  ]) {
    writeFileSync(file, JSON.stringify({...written, ...empty}))
    vi.stubEnv('THUMBJAR_SESSION', file)

    await expect(openJar().thumb.enter().run()).rejects.toThrow(STARTED_BY_RUN)
  }
  vi.unstubAllEnvs()
})

test("drives the device the session names, not the one this process's environment names", async () => {
  const directory = workspace()
  // Environment A: the device a `thumbjar run` of its own prepared, which this process was started with.
  vi.stubEnv('ANDROID_SERIAL', 'emulator-A')
  vi.stubEnv('THUMBJAR_IOS_UDID', 'SIM-A')
  vi.stubEnv('THUMBJAR_IOS_VERSION', '18.0')
  observed.handed.length = 0
  observed.watching = true
  onTestFinished(() => {
    vi.unstubAllEnvs()
    observed.handed.length = 0
    observed.watching = false
  })
  // Session B: another device entirely, which is the one this call is for.
  const fields = {
    serial: 'emulator-B',
    udid: 'SIM-B',
    iosVersion: '26.2',
    wdaPath: '/runner.app',
    appiumUrl: 'http://127.0.0.1:9999',
  }
  vi.stubEnv('THUMBJAR_SESSION', session(directory, fields))

  await openJar()
    .thumb.enter()
    .run()
    .catch(() => undefined)

  expect(observed.handed.map(({resolved}) => resolved)).toEqual([
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'enter'}],
      out: directory,
      serial: 'emulator-B',
      udid: 'SIM-B',
      iosVersion: '26.2',
      wdaPath: '/runner.app',
      appiumUrl: 'http://127.0.0.1:9999',
    },
  ])
})

test('leaves the device to the transports when the session names none', async () => {
  const directory = workspace()
  vi.stubEnv('THUMBJAR_SESSION', session(directory))
  observed.handed.length = 0
  observed.watching = true
  onTestFinished(() => {
    vi.unstubAllEnvs()
    observed.handed.length = 0
    observed.watching = false
  })

  await openJar()
    .thumb.enter()
    .run()
    .catch(() => undefined)

  expect(
    observed.handed.map(({resolved}) => Object.keys(resolved as object).sort()),
  ).toEqual([['keyboard', 'out', 'steps', 'url']])
})
