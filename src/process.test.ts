import {spawn, spawnSync} from 'node:child_process'
import {
  existsSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  writeFileSync,
  watch,
  rmSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {expect, onTestFinished, test, vi} from 'vitest'
import {descriptorProbe, processAlive} from './process-state.test-support.ts'
import {entry, execute, killGroup} from './process.ts'

const workers = [
  'bin',
  'guard',
  'prepare/capture',
  'prepare/setup-ja',
  'prepare/dictionary',
  'prepare/keys',
  'run/check',
  'run/logcat',
]

test('resolves every default worker from the source package root', () => {
  expect(
    workers.map((name) => ({
      name,
      exists: existsSync(entry(name)),
      path: entry(name).endsWith(`/src/${name}.ts`),
    })),
  ).toEqual([
    {name: 'bin', exists: true, path: true},
    {name: 'guard', exists: true, path: true},
    {name: 'prepare/capture', exists: true, path: true},
    {name: 'prepare/setup-ja', exists: true, path: true},
    {name: 'prepare/dictionary', exists: true, path: true},
    {name: 'prepare/keys', exists: true, path: true},
    {name: 'run/check', exists: true, path: true},
    {name: 'run/logcat', exists: true, path: true},
  ])
})

test('resolves every default worker from the built package root', async () => {
  const directory = fileURLToPath(
    new URL('dist/', import.meta.resolve('thumbjar/package.json')),
  )
  const processChunk = readdirSync(directory).find(
    (name) =>
      name.startsWith('process-') &&
      name.endsWith('.js') &&
      readFileSync(directory + name, 'utf8').includes('function entry('),
  )
  if (!processChunk) {
    throw new Error('build thumbjar before running its unit tests')
  }
  const compiled = await import(pathToFileURL(directory + processChunk).href)
  const resolveEntry: typeof entry = Object.values(compiled).find(
    (value): value is typeof entry =>
      typeof value === 'function' && value.name === 'entry',
  )!
  expect(
    workers.map((name) => ({
      name,
      exists: existsSync(resolveEntry(name)),
      path: resolveEntry(name).endsWith(`/dist/${name}.js`),
    })),
  ).toEqual([
    {name: 'bin', exists: true, path: true},
    {name: 'guard', exists: true, path: true},
    {name: 'prepare/capture', exists: true, path: true},
    {name: 'prepare/setup-ja', exists: true, path: true},
    {name: 'prepare/dictionary', exists: true, path: true},
    {name: 'prepare/keys', exists: true, path: true},
    {name: 'run/check', exists: true, path: true},
    {name: 'run/logcat', exists: true, path: true},
  ])
})

// Here execute resolves when the stage's pipes close. The kernel drops an exiting process's descriptors before its
// pipes close. So the stage can still be finishing its exit, but it holds no descriptor.
test('kills the stage and leaves it no descriptor before execute resolves when only its guard is SIGKILLed', async () => {
  let stagePid: number | undefined
  let guardPid: number | undefined
  const running = execute('bash', ['-c', 'echo "$$ $PPID"; exec sleep 301.5'], {
    seconds: 3,
    killAfter: 2,
    stdout: (chunk) => {
      ;[stagePid, guardPid] = chunk.toString().trim().split(' ').map(Number)
    },
  })
  try {
    await vi.waitFor(() => expect(typeof guardPid).toEqual('number'))
    // A host that cannot inspect a live stage must not pass the cleanup checks below.
    expect(processAlive(stagePid!)).toEqual(true)
    const live = descriptorProbe(stagePid!)
    onTestFinished(live.close)
    expect(live.read()).toContain('1')
    const afterExit = descriptorProbe(stagePid!)
    onTestFinished(afterExit.close)
    process.kill(guardPid!, 'SIGKILL')
    expect((await running).status).toEqual(137)
    expect(afterExit.read()).toEqual([])
    await vi.waitFor(() => expect(processAlive(stagePid!)).toEqual(false), {
      timeout: 5_000,
    })
  } finally {
    for (const pid of [stagePid, guardPid]) {
      if (pid !== undefined) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
    }
    await running
  }
}, 10_000)

test('requires thumbjar to start a guard with IPC', () => {
  const result = spawnSync(process.execPath, [entry('guard')], {
    encoding: 'utf8',
  })
  expect({status: result.status, stderr: result.stderr}).toEqual({
    status: 2,
    stderr: 'thumbjar guard must be started by thumbjar\n',
  })
})

test('forwards process-only SIGTERM through the guard and leaves no stage writer', async () => {
  expect(await stopGuardedStage('SIGTERM', false)).toEqual({
    status: 143,
    ready: ['stage', 'descendant'],
    alive: [],
    terminated: ['descendant', 'stage'],
  })
})

test('forwards process-only SIGINT through the guard and leaves no stage writer', async () => {
  expect(await stopGuardedStage('SIGINT', false)).toEqual({
    status: 130,
    ready: ['stage', 'descendant'],
    alive: [],
    terminated: ['descendant', 'stage'],
  })
})

test('ends the stage and descendants when the run group receives SIGTERM', async () => {
  expect(await stopGuardedStage('SIGTERM', true)).toEqual({
    status: 143,
    ready: ['stage', 'descendant'],
    alive: [],
    terminated: ['descendant', 'stage'],
  })
})

test('ends the stage and descendants when the run group receives SIGKILL', async () => {
  expect(await stopGuardedStage('SIGKILL', true)).toEqual({
    status: null,
    ready: ['stage', 'descendant'],
    alive: [],
    terminated: ['descendant', 'stage'],
  })
})

test('leaves no recorded writer after the guard shuts down on disconnect', async () => {
  expect(await stopGuardedStage('disconnect', false)).toEqual({
    status: null,
    ready: ['stage', 'descendant'],
    alive: [],
    terminated: ['descendant', 'stage'],
  })
})

test('ends the stage and descendants when only the run process is SIGKILLed', async () => {
  expect(await stopGuardedStage('SIGKILL', false)).toEqual({
    status: null,
    ready: ['stage', 'descendant'],
    alive: [],
    terminated: ['descendant', 'stage'],
  })
})

async function stopGuardedStage(
  signal: 'SIGTERM' | 'SIGINT' | 'SIGKILL' | 'disconnect',
  group: boolean,
) {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-guard-contract-'))
  const resources: {
    watcher?: ReturnType<typeof watch>
    exited?: Promise<number | null>
  } = {}
  onTestFinished(async () => {
    resources.watcher?.close()
    const records = join(directory, 'writers')
    const runnerRecord = join(directory, 'runner-pid')
    const lines = existsSync(records)
      ? readFileSync(records, 'utf8')
          .trim()
          .split('\n')
          .map((line) => line.split(' '))
      : []
    const runnerPid = existsSync(runnerRecord)
      ? Number(readFileSync(runnerRecord, 'utf8'))
      : undefined
    const pids = [
      runnerPid,
      ...lines.flatMap((line) => line.slice(1).map(Number)),
    ].filter((pid): pid is number => pid !== undefined)
    const groups = [
      runnerPid,
      ...lines
        .filter((line) => line[0] === 'stage')
        .map((line) => Number(line[2])),
    ].filter((pid): pid is number => pid !== undefined)
    for (const pid of groups) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
    }
    for (const pid of pids) {
      if (processAlive(pid)) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
    }
    await resources.exited
    await vi.waitFor(() => expect(pids.filter(processAlive)).toEqual([]))
    rmSync(directory, {recursive: true, force: true})
  })
  const records = join(directory, 'writers')
  const stage = join(directory, 'stage.sh')
  const runner = join(directory, 'runner.mjs')
  // Block in read, not in opening the FIFO. On macOS, interrupting open makes Bash
  // write to the killed runner's closed stderr and die before its trap runs.
  writeFileSync(
    stage,
    `#!/bin/bash
trap 'echo stage >> "${directory}/terminated"; wait; exit 0' TERM INT
printf 'stage %s %s\\n' "$$" "$PPID" >> '${records}'
bash -c 'trap "echo descendant >> ${directory}/terminated; exit 0" TERM INT; printf "descendant %s\\n" "$$" >> "${records}"; read -r line <> "${directory}/hold"' &
wait
`,
  )
  const fifo = spawnSync('mkfifo', [join(directory, 'hold')])
  expect(fifo.status).toEqual(0)
  writeFileSync(
    runner,
    `import {execute, termination} from ${JSON.stringify(new URL('process.ts', import.meta.url).href)}
const stop=termination()
try {await execute('/bin/bash',[${JSON.stringify(stage)}],{killAfter:0.5,signal:stop.signal})}catch{}finally{stop.dispose()}
process.exitCode=stop.status()
`,
  )
  const child =
    signal === 'disconnect'
      ? spawn(
          process.execPath,
          [
            entry('guard'),
            JSON.stringify({
              command: '/bin/bash',
              args: [stage],
              killAfter: 0.5,
            }),
          ],
          {detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc']},
        )
      : spawn(process.execPath, [runner], {detached: true, stdio: 'ignore'})
  writeFileSync(join(directory, 'runner-pid'), String(child.pid))
  resources.exited = new Promise<number | null>((resolve) =>
    child.once('exit', resolve),
  )
  let pids: number[] = []
  const ready = Promise.withResolvers<void>()
  const recordWriters = () => {
    if (!existsSync(records)) {
      return
    }
    const lines = readFileSync(records, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' '))
    if (lines.length === 2) {
      pids = lines.flatMap((line) => line.slice(1).map(Number))
      ready.resolve()
    }
  }
  resources.watcher = watch(directory, recordWriters)
  recordWriters()
  await ready.promise
  expect(
    readFileSync(records, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ')[0]),
  ).toEqual(['stage', 'descendant'])
  if (signal === 'disconnect') {
    child.disconnect()
  } else {
    process.kill(group ? -child.pid! : child.pid!, signal)
  }
  const status = await resources.exited
  await vi.waitFor(() => expect(pids.filter(processAlive)).toEqual([]))
  return {
    status,
    ready: readFileSync(records, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ')[0]),
    alive: pids.filter(processAlive),
    terminated: readFileSync(join(directory, 'terminated'), 'utf8')
      .trim()
      .split('\n')
      .sort(),
  }
}

test('writes stdin text to an unguarded child and closes its stdin', async () => {
  expect(
    await execute(
      process.execPath,
      [
        '-e',
        "process.stdin.on('data', (chunk) => process.stdout.write('got ' + chunk)).on('end', () => process.stdout.write('end'))",
      ],
      {group: false, killAfter: 1, seconds: 10, stdin: {text: 'no\n'}},
    ),
  ).toEqual({status: 0, stdout: 'got no\nend', stderr: ''})
})

test('gives an unguarded child no stdin by default', async () => {
  expect(
    await execute(
      process.execPath,
      [
        '-e',
        "process.stdout.write(String(require('node:fs').fstatSync(0).isFIFO()))",
      ],
      {group: false, killAfter: 1, seconds: 10},
    ),
  ).toEqual({status: 0, stdout: 'false', stderr: ''})
})

// macOS reports EPERM, not ESRCH, for a group with nothing left that can be signalled, such as a guard's group after
// it SIGKILLed itself, and a finished stage must not turn that into a crash.
test('finishes a guarded stage when signalling its already-ended group gives EPERM', async () => {
  const kill = process.kill.bind(process)
  const signalled: number[] = []
  const spy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid < 0) {
      signalled.push(pid)
      throw Object.assign(new Error('kill EPERM'), {
        code: 'EPERM',
        errno: -1,
        syscall: 'kill',
      })
    }
    return kill(pid, signal)
  })
  onTestFinished(() => spy.mockRestore())
  expect(
    await execute(process.execPath, ['-e', "process.stdout.write('ok')"], {
      killAfter: 1,
      seconds: 10,
    }),
  ).toEqual({status: 0, stdout: 'ok', stderr: ''})
  expect(signalled.length).toBeGreaterThan(0)
})

test('still throws when signalling a group fails for another reason', () => {
  const spy = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('kill EINVAL'), {code: 'EINVAL'})
  })
  onTestFinished(() => spy.mockRestore())
  expect(() => killGroup(1234, 'SIGKILL')).toThrow('kill EINVAL')
})

// A status of 124 or 137 does not say the call ran out of time: the child can exit with it, or take SIGKILL from
// elsewhere, as from the kernel's OOM killer. Only `timedOut` does.
test.for([
  {name: 'an unguarded', group: false},
  {name: 'a guarded', group: true},
])(
  'says $name call timed out only when its seconds stopped it',
  {timeout: 15_000},
  async ({group}) => {
    const run = (script: string) =>
      execute(process.execPath, ['-e', script], {
        group,
        seconds: 1,
        killAfter: 1,
      })
    expect(
      await Promise.all([
        run('process.exit(124)'),
        run('process.exit(137)'),
        run("process.kill(process.pid, 'SIGKILL')"),
        run('setInterval(() => {}, 1000)'),
        run("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"),
      ]),
    ).toEqual([
      {status: 124, stdout: '', stderr: ''},
      {status: 137, stdout: '', stderr: ''},
      {status: 137, stdout: '', stderr: ''},
      {status: 124, stdout: '', stderr: '', timedOut: true},
      {status: 137, stdout: '', stderr: '', timedOut: true},
    ])
  },
)

test('writes stdin text to a guarded stage and closes its stdin', async () => {
  expect(
    await execute(
      process.execPath,
      [
        '-e',
        "process.stdin.on('data', (chunk) => process.stdout.write('got ' + chunk)).on('end', () => process.stdout.write('end'))",
      ],
      {killAfter: 1, seconds: 10, stdin: {text: 'no\n'}},
    ),
  ).toEqual({status: 0, stdout: 'got no\nend', stderr: ''})
})

// sdkmanager reads its licence answers from setup's stdin: `yes` piped in CI, a person at a terminal locally. A guarded
// stage is in its own session, which has no controlling terminal, so reading a terminal it inherited raises no
// SIGTTIN as reading it from a background group of the terminal's session would.
test.for([
  {name: 'a pipe', terminal: false},
  {name: 'a terminal', terminal: true},
])(
  "gives a guarded stage this process's stdin when it is $name",
  {timeout: 15_000},
  ({terminal}, {skip}) => {
    // util-linux's `script`, which macOS lacks.
    skip(
      terminal && spawnSync('script', ['--version']).status !== 0,
      'needs util-linux script',
    )
    const reader = `
      const {execute} = await import(${JSON.stringify(new URL('./process.ts', import.meta.url).href)})
      const result = await execute(process.execPath, ['-e', ${JSON.stringify(
        "process.stdout.write('tty=' + require('node:tty').isatty(0) + ' '); process.stdin.once('data', (chunk) => { process.stdout.write('got ' + chunk.toString().trim()); process.exit(0) })",
      )}], {killAfter: 1, seconds: 10, stdin: 'inherit', collect: false, stdout: (chunk) => process.stdout.write(chunk)})
      process.stdout.write(' status ' + result.status)
    `
    const node = [process.execPath, '--input-type=module', '-e', reader]
    // `script` runs the reader on a new terminal as its session's foreground, and types `y` into it a second later.
    const result = terminal
      ? spawnSync(
          'sh',
          ['-c', `(sleep 1; printf 'y\\n') | script -qec "$READER" /dev/null`],
          {
            env: {
              ...process.env,
              READER: node
                .map((arg) => `'${arg.replaceAll("'", "'\\''")}'`)
                .join(' '),
            },
            encoding: 'utf8',
            timeout: 12_000,
          },
        )
      : spawnSync(node[0]!, node.slice(1), {
          input: 'y\n',
          encoding: 'utf8',
          timeout: 12_000,
        })
    // A terminal echoes the typed `y`, wherever it lands in the output.
    expect(
      result.stdout.replaceAll('\r', '').replace('y\n', '').trim(),
    ).toEqual(`tty=${terminal} got y status 0`)
  },
)
