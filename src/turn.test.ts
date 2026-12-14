import {spawn} from 'node:child_process'
import {getEventListeners} from 'node:events'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import net from 'node:net'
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

/** A plain TCP server on 127.0.0.1 that runs `onConnection` for each caller, closed when the test ends. */
async function otherServer(onConnection: (socket: net.Socket) => void) {
  const other = net.createServer((socket) => {
    socket.on('error', () => {})
    onConnection(socket)
  })
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
  onTestFinished(
    () => new Promise<void>((resolve) => other.close(() => resolve())),
  )
  const listening = other.address() as net.AddressInfo
  return `127.0.0.1:${listening.port}`
}

test('refuses a server that is not a thumbjar turn server, and does no work', async () => {
  const address = await otherServer((socket) => {
    socket.write('SSH-2.0-unrelated-server\r\n')
  })
  let entered = false

  await expect(
    takeTurn(address, undefined, () => {
      entered = true
      return Promise.resolve('took it')
    }),
  ).rejects.toThrow('is not a thumbjar turn server')
  expect(entered).toEqual(false)
})

test('fails the call when the connection resets while it holds the turn, without an uncaught error', async () => {
  let reset!: () => void
  const address = await otherServer((socket) => {
    socket.write('thumbjar turn\n')
    reset = () => socket.resetAndDestroy()
  })
  const uncaught: unknown[] = []
  const record = (error: unknown) => uncaught.push(error)
  process.on('uncaughtException', record)
  onTestFinished(() => {
    process.removeListener('uncaughtException', record)
  })

  const call = takeTurn(address, undefined, async () => {
    reset()
    await new Promise((resolve) => setTimeout(resolve, 200))
    return 'took it'
  })

  await expect(call).rejects.toThrow(
    'thumbjar lost the device turn from the server',
  )
  expect(uncaught).toEqual([])
})

test('leaves no abort listener on the signal once its calls have settled', async () => {
  const turns = await server()
  const controller = new AbortController()
  const before = getEventListeners(controller.signal, 'abort').length

  for (let call = 0; call < 3; call++) {
    await takeTurn(turns.address, controller.signal, () =>
      Promise.resolve('took it'),
    )
  }
  await expect(
    takeTurn(turns.address, controller.signal, () =>
      Promise.reject(new Error('the device call failed')),
    ),
  ).rejects.toThrow('the device call failed')

  expect(getEventListeners(controller.signal, 'abort').length).toEqual(before)
})

test('fails the call when the server sends anything after the grant', async () => {
  const address = await otherServer((socket) => {
    socket.write('thumbjar turn\n')
    setTimeout(() => socket.write('extra'), 20)
  })

  await expect(
    takeTurn(address, undefined, async () => {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return 'took it'
    }),
  ).rejects.toThrow('is not a thumbjar turn server')
})

test('fails the call when the run stops serving turns while the call holds one', async () => {
  const turns = await serveTurns()
  let holding!: () => void
  const held = new Promise<void>((resolve) => {
    holding = resolve
  })
  const call = takeTurn(turns.address, undefined, async () => {
    holding()
    await new Promise((resolve) => setTimeout(resolve, 200))
    return 'took it'
  })
  await held

  await turns.close()

  await expect(call).rejects.toThrow('the run stopped serving turns')
})
