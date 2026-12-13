import {spawn} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect, onTestFinished, test} from 'vitest'
import {serveTurns, takeTurn} from './turn.ts'

function workspace() {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-turn-'))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  return directory
}

/** A turn server, closed when the test ends however it ends. */
async function server() {
  const turns = await serveTurns()
  onTestFinished(() => turns.close())
  return turns
}

/**
 * A worker that appends `<name> waiting` to `order`, takes the turn, appends `<name> in`, holds it until
 * the file `release` appears, then appends `<name> out` and gives it back. Each is its own process, as the
 * workers of one command are. The `waiting` line is written before it reaches for the turn, so a test can
 * wait for a worker to be contending without waiting on a clock. Its pid is on stdout once it is up.
 */
function worker(options: {
  address: string
  directory: string
  order: string
  name: string
  release: string
  /** Whether it ignores SIGTERM, so a test can take it down with SIGKILL alone while it holds the turn. */
  stubborn?: boolean
}) {
  const source = `import {appendFileSync, existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {takeTurn} from ${JSON.stringify(fileURLToPath(new URL('./turn.ts', import.meta.url)))}
const {address, order, name, release, stubborn} = ${JSON.stringify(options)}
if (stubborn) {
  process.on('SIGTERM', () => {})
}
appendFileSync(order, name + ' waiting\\n')
await takeTurn(address, undefined, async () => {
  appendFileSync(order, name + ' in\\n')
  process.stdout.write(String(process.pid) + '\\n')
  while (!existsSync(release)) {
    await delay(10)
  }
  appendFileSync(order, name + ' out\\n')
})
`
  const file = join(options.directory, `${options.name}.mjs`)
  writeFileSync(file, source)
  const child = spawn(process.execPath, [file], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let output = ''
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString()
  })
  const exited = new Promise<number | null>((resolve) =>
    child.on('exit', (code) => resolve(code)),
  )
  onTestFinished(() => {
    child.kill('SIGKILL')
  })
  return {child, exited, pid: () => Number(output.trim())}
}

/** The lines `order` holds, without the trailing newline. */
function lines(order: string): string[] {
  const text = readFileSync(order, 'utf8')
  return text === '' ? [] : text.trimEnd().split('\n')
}

test('two processes take turns on the device, one holding it while the other waits', async () => {
  const directory = workspace()
  const turns = await server()
  const order = join(directory, 'order')
  writeFileSync(order, '')
  const release = join(directory, 'release')
  const shared = {address: turns.address, directory, order, release}

  const first = worker({...shared, name: 'first'})
  // Only once the first holds the turn, so the second always finds it taken and has to wait for it.
  await expect
    .poll(() => lines(order), {timeout: 10_000})
    .toEqual(['first waiting', 'first in'])
  const second = worker({...shared, name: 'second'})
  // The second reached the server: whether it waits for its turn or drives the device beside the first is
  // decided from here on, with no clock to outrun.
  await expect
    .poll(() => lines(order), {timeout: 10_000})
    .toEqual(['first waiting', 'first in', 'second waiting'])
  writeFileSync(release, '')
  await Promise.all([first.exited, second.exited])

  expect(lines(order)).toEqual([
    'first waiting',
    'first in',
    'second waiting',
    'first out',
    'second in',
    'second out',
  ])
}, 30_000)

test('passes the turn on when the process holding it is killed, with nothing to clean up', async () => {
  const directory = workspace()
  const turns = await server()
  const order = join(directory, 'order')
  writeFileSync(order, '')
  const release = join(directory, 'release')
  const shared = {address: turns.address, directory, order, release}

  // It ignores SIGTERM, so only the SIGKILL below ends it, and it never gives the turn back itself.
  const holder = worker({...shared, name: 'holder', stubborn: true})
  await expect.poll(() => holder.pid(), {timeout: 10_000}).toBeGreaterThan(0)
  const waiter = worker({...shared, name: 'waiter'})
  await expect
    .poll(() => lines(order), {timeout: 10_000})
    .toEqual(['holder waiting', 'holder in', 'waiter waiting'])

  process.kill(holder.pid(), 'SIGKILL')
  await holder.exited

  // The holder wrote no `holder out`: it died holding the turn, and the waiter got it all the same.
  await expect
    .poll(() => lines(order), {timeout: 10_000})
    .toEqual(['holder waiting', 'holder in', 'waiter waiting', 'waiter in'])
  writeFileSync(release, '')
  await waiter.exited
  expect(lines(order)).toEqual([
    'holder waiting',
    'holder in',
    'waiter waiting',
    'waiter in',
    'waiter out',
  ])
}, 30_000)

test('waits for its turn no longer than the signal allows, and leaves the holder its turn', async () => {
  const directory = workspace()
  const turns = await server()
  const order = join(directory, 'order')
  writeFileSync(order, '')
  const release = join(directory, 'release')
  const holder = worker({
    address: turns.address,
    directory,
    order,
    release,
    name: 'holder',
  })
  await expect
    .poll(() => lines(order), {timeout: 10_000})
    .toEqual(['holder waiting', 'holder in'])
  const give = new AbortController()

  let entered = false
  const waiting = takeTurn(turns.address, give.signal, () => {
    entered = true
    return Promise.resolve('took it')
  })
  give.abort(new Error('the test timed out'))

  await expect(waiting).rejects.toThrow('the test timed out')
  expect(entered).toEqual(false)
  // The holder still holds it, and gives it back itself.
  writeFileSync(release, '')
  await holder.exited
  expect(lines(order)).toEqual(['holder waiting', 'holder in', 'holder out'])
}, 30_000)

test('gives the turn back when the work rejects, so the next caller gets it', async () => {
  const turns = await server()
  const order: string[] = []

  await expect(
    takeTurn(turns.address, undefined, () => {
      order.push('first in')
      return Promise.reject(new Error('the device call failed'))
    }),
  ).rejects.toThrow('the device call failed')
  const second = await takeTurn(turns.address, undefined, () => {
    order.push('second in')
    return Promise.resolve('took it')
  })

  expect({order, second}).toEqual({
    order: ['first in', 'second in'],
    second: 'took it',
  })
}, 30_000)

test('names `thumbjar run` when no run is serving the turn', async () => {
  const turns = await serveTurns()
  const {address} = turns
  await turns.close()

  await expect(
    takeTurn(address, undefined, () => Promise.resolve('took it')),
  ).rejects.toThrow(
    `thumbjar did not get the device turn from the server at ${address}`,
  )
})

test('ends the wait when the run stops serving turns while a caller waits for one', async () => {
  const turns = await serveTurns()
  let holding!: () => void
  const held = new Promise<void>((resolve) => {
    holding = resolve
  })
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const holder = takeTurn(turns.address, undefined, async () => {
    holding()
    await released
  })
  await held
  const waiting = takeTurn(turns.address, undefined, () =>
    Promise.resolve('took it'),
  )

  await turns.close()

  // The wait ends naming the server the run no longer serves, rather than hanging on a turn nobody will
  // hand out.
  await expect(waiting).rejects.toThrow(
    'thumbjar did not get the device turn from the server',
  )
  release()
  await holder
})
