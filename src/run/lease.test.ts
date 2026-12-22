import * as childProcesses from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, onTestFinished, test} from 'vitest'
import {acquire, LeaseBusy} from './lease.ts'

function registry() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-lease-')))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  const path = join(directory, 'registry')
  mkdirSync(path, {mode: 0o700})
  return path
}

/** Takes the lease, and says whether it is held or whose it is. */
function attempt(path: string, resource = 'out-1-1') {
  try {
    return {lease: acquire(resource, path), outcome: 'held'}
  } catch (error) {
    if (error instanceof LeaseBusy) {
      return {lease: undefined, outcome: `busy ${error.pid}`}
    }
    throw error
  }
}

/** The PID of a process that has ended, which no one has reused within this test. */
function deadPid() {
  const child = childProcesses.spawnSync(process.execPath, ['-e', ''])
  return child.pid
}

/** Leaves a lease on `resource` held by `pid`, as a process that ended without releasing it does. */
function leave(path: string, resource: string, pid: number) {
  mkdirSync(join(path, resource, `${pid}-0123456789abcdef`), {recursive: true})
}

test('lets the first taker hold a lease, and refuses the second naming the first', () => {
  const path = registry()
  const first = attempt(path)
  expect([first.outcome, attempt(path).outcome]).toEqual([
    'held',
    `busy ${process.pid}`,
  ])
})

test('frees a lease on release, takes it again and never errors on a second release', () => {
  const path = registry()
  const first = attempt(path).lease!
  first.release()
  first.release()
  expect(readdirSync(path)).toEqual([])
  expect(attempt(path).outcome).toEqual('held')
})

test('keeps leases on different resources apart', () => {
  const path = registry()
  expect([
    attempt(path, 'out-1-1').outcome,
    attempt(path, 'out-1-2').outcome,
  ]).toEqual(['held', 'held'])
})

test('takes over a lease whose holder has ended, and leaves one whose holder is alive however old', () => {
  const path = registry()
  leave(path, 'out-1-1', deadPid()!)
  leave(path, 'out-1-2', process.pid)
  expect([
    attempt(path, 'out-1-1').outcome,
    attempt(path, 'out-1-2').outcome,
  ]).toEqual(['held', `busy ${process.pid}`])
})

test('takes over an empty directory left where a holder released', () => {
  const path = registry()
  mkdirSync(join(path, 'out-1-1'), {recursive: true})
  expect(attempt(path).outcome).toEqual('held')
})

test('refuses a lease it cannot tell the holder of, rather than taking it', () => {
  const path = registry()
  mkdirSync(join(path, 'out-1-1', 'not-a-token'), {recursive: true})
  mkdirSync(join(path, 'out-1-2', `${deadPid()}-0123456789abcdef`), {
    recursive: true,
  })
  mkdirSync(join(path, 'out-1-2', `${process.pid}-0123456789abcdef`))
  writeFileSync(join(path, 'out-1-3'), '')
  expect([
    attempt(path, 'out-1-1').outcome,
    attempt(path, 'out-1-2').outcome,
    attempt(path, 'out-1-3').outcome,
  ]).toEqual(['busy undefined', 'busy undefined', 'busy undefined'])
  expect(existsSync(join(path, 'out-1-1', 'not-a-token'))).toEqual(true)
})

test('leaves no staging directory behind, held or refused', () => {
  const path = registry()
  const first = attempt(path).lease!
  attempt(path)
  expect(readdirSync(path)).toEqual(['out-1-1'])
  first.release()
})

test('refuses a registry that is a link or open to other users, and creates it private', () => {
  const path = registry()
  const created = join(path, '..', 'created')
  attempt(created).lease!.release()
  expect(statSync(created).mode & 0o777).toEqual(0o700)
  const link = join(path, '..', 'link')
  symlinkSync(path, link)
  const open = join(path, '..', 'open')
  mkdirSync(open)
  chmodSync(open, 0o777)
  for (const refused of [link, open]) {
    expect(() => acquire('out-1-1', refused)).toThrow('only this user can use')
  }
})

test('does not remove the successor of a holder that released, when the lease is released again late', () => {
  const path = registry()
  const first = attempt(path).lease!
  first.release()
  const successor = attempt(path)
  // The first release already ran, so a late one must not remove what the successor now holds.
  first.release()
  expect([successor.outcome, attempt(path).outcome]).toEqual([
    'held',
    `busy ${process.pid}`,
  ])
})

/**
 * Child processes that each take one lease once `go` is written to their stdin, say whether they hold it, and keep it
 * until their stdin ends. Each says `ready` when it is waiting for `go`. Answers what each said, once all have.
 */
async function race(path: string, count: number, resource = 'out-1-1') {
  const script = `
import {acquire, LeaseBusy} from ${JSON.stringify(new URL('./lease.ts', import.meta.url).href)}
process.stdin.once('data', () => {
  try {
    acquire(${JSON.stringify(resource)}, ${JSON.stringify(path)})
    console.log('held')
  } catch (error) {
    console.log(error instanceof LeaseBusy ? 'busy' : String(error))
  }
})
console.log('ready')
`
  const file = join(path, '..', 'race.mjs')
  writeFileSync(file, script)
  const children = Array.from({length: count}, () => {
    const child = childProcesses.spawn(process.execPath, [file], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    onTestFinished(() => {
      child.kill('SIGKILL')
    })
    return child
  })
  /** The next line `child` writes, or a failure if it ends first. */
  const line = (child: childProcesses.ChildProcess) =>
    new Promise<string>((done, fail) => {
      let text = ''
      const onData = (chunk: Buffer) => {
        text += chunk
        if (text.includes('\n')) {
          child.stdout!.off('data', onData)
          done(text.trim())
        }
      }
      child.stdout!.on('data', onData)
      child.once('close', (status) =>
        fail(new Error(`ended with ${status} after ${JSON.stringify(text)}`)),
      )
    })
  const within = <Result>(promise: Promise<Result>, what: string) => {
    let timer: NodeJS.Timeout | undefined
    return Promise.race([
      promise,
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error(`no ${what} in 20s`)), 20_000)
      }),
    ]).finally(() => clearTimeout(timer))
  }
  // Every contender says it is waiting before the first is let go.
  const ready = await within(Promise.all(children.map(line)), 'readiness')
  expect(ready).toEqual(Array<string>(count).fill('ready'))
  const answers = Promise.all(children.map(line))
  for (const child of children) {
    child.stdin.write('go\n')
  }
  const said = await within(answers, 'answer')
  for (const child of children) {
    child.stdin.end()
  }
  return said.sort()
}

test('lets exactly one of many simultaneous processes take a free lease', async () => {
  const path = registry()
  const said = await race(path, 12)
  expect(said).toEqual([...Array<string>(11).fill('busy'), 'held'])
}, 60_000)

test('lets exactly one of many simultaneous processes take over the lease of a holder that ended', async () => {
  const path = registry()
  leave(path, 'out-1-1', deadPid()!)
  const said = await race(path, 12)
  expect(said).toEqual([...Array<string>(11).fill('busy'), 'held'])
}, 60_000)
