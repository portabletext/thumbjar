// One device, one driver. The driver serialises the calls of its own process; a command `thumbjar run`
// starts may run several worker processes, and they take turns through a server the run listens on for as
// long as the command runs. Its address goes in the session file, which every call reads.
//
// A call asks for the turn over one connection and gives it back by closing that connection. Nothing says
// who holds it beyond the connection itself, so a worker that dies passes the turn on with nothing to
// detect and nothing to clean up: the kernel closes its socket with it.
//
// It listens on 127.0.0.1 rather than on a socket file in the out directory, because a Unix socket path is
// about a hundred bytes long on every platform and an out directory under a deep project root or a macOS
// temporary directory is longer than that. The port is the kernel's to pick, and the run writes it into the
// session beside everything else a call reads.

import net from 'node:net'

/**
 * What the server writes to the connection whose turn it is, and the only thing either side sends. It names
 * thumbjar so that a session pointing at some other service is refused rather than taken for a grant.
 */
const GRANTED = Buffer.from('thumbjar turn\n')

/** The server `thumbjar run` runs while the command types, which hands out the device's turn. */
export type TurnServer = {
  /** `host:port`, which the run writes into the session for the calls to connect to. */
  address: string
  /** Stop handing out turns and drop every connection, held and waiting alike. */
  close(): Promise<void>
}

/**
 * Serve the device's turn on 127.0.0.1, one caller at a time in the order they connected. A caller holds
 * the turn until its connection closes, however it closes: a worker killed while it types passes the turn
 * to the next caller the moment its socket does.
 */
export async function serveTurns(): Promise<TurnServer> {
  // The head of the queue holds the turn; the rest wait in arrival order.
  const queue: net.Socket[] = []
  const grantHead = () => {
    // A head whose peer is already gone fails this write, and its `close` hands the turn on.
    queue[0]?.write(GRANTED)
  }
  const server = net.createServer((socket) => {
    // A worker killed while it holds the turn resets its connection; that is how it gives the turn back,
    // not an error of this server's.
    socket.on('error', () => {})
    socket.on('close', () => {
      const place = queue.indexOf(socket)
      if (place === -1) {
        return
      }
      queue.splice(place, 1)
      // Only the holder's departure passes the turn on. A waiter that gave up leaves the queue in place.
      if (place === 0) {
        grantHead()
      }
    })
    queue.push(socket)
    if (queue.length === 1) {
      grantHead()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const listening = server.address()
  if (listening === null || typeof listening === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    throw new Error('The device turn server could not get a port.')
  }
  return {
    address: `${listening.address}:${listening.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        // `close` stops new connections and waits for the open ones, which a holder keeps open for as long
        // as it types. The command these belong to has ended, so they go with the server.
        for (const socket of [...queue]) {
          socket.destroy()
        }
      }),
  }
}

/**
 * Run `work` while holding the device's turn, which the server at `address` hands out in the order the
 * callers reach it, and give the turn back however `work` ends.
 *
 * `signal` ends the wait: a test whose timeout aborts stops waiting for its turn, and the caller holding it
 * keeps it. A process that dies while it waits leaves the queue for the same reason a process that dies
 * holding the turn passes it on: either way its connection closes.
 */
export async function takeTurn<T>(
  address: string,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted()
  const socket = connecting(address)
  const aborted = signal === undefined ? undefined : whenAborted(signal)
  try {
    // One wait for the whole of asking: an abort in it rejects with the signal's own reason whether the
    // caller was still reaching the server or already queued behind the process holding the turn.
    await Promise.race([
      granted(socket, address),
      ...(aborted === undefined ? [] : [aborted.promise]),
    ])
    // On 127.0.0.1 a held connection ends only when this process closes it or dies, or when the run closes
    // the server because the command is over; nothing else on the machine resets it. Ending a connection
    // is how a holder gives the turn back, so the server cannot tell a loss from a release, and the work
    // already in flight finishes either way. What the call can do is report it: an error or a close here
    // fails the call once its work ends instead of escaping as an uncaught error, and anything the server
    // sends after the grant is not thumbjar's.
    let lost: Error | undefined
    socket.on('error', (error) => {
      lost ??= error
    })
    socket.once('close', () => {
      lost ??= new Error('the run stopped serving turns')
    })
    socket.on('data', () => {
      lost ??= new Error(
        'the server sent more than the grant, so it is not a thumbjar turn server',
      )
    })
    const result = await work()
    if (lost !== undefined) {
      throw new Error(
        `thumbjar lost the device turn from the server at ${address} while it typed: ${lost.message}`,
        {cause: lost},
      )
    }
    return result
  } finally {
    aborted?.dispose()
    // The turn goes back here, by the one thing that says this caller held it.
    socket.destroy()
  }
}

/** A promise that rejects with `signal`'s own reason once it aborts, and a way to stop listening. */
function whenAborted(signal: AbortSignal): {
  promise: Promise<never>
  dispose(): void
} {
  let onAbort = () => {}
  const promise = new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, {once: true})
  })
  // A caller that only reads this promise inside a race may never await it after the race settles.
  promise.catch(() => {})
  return {promise, dispose: () => signal.removeEventListener('abort', onAbort)}
}

/** A socket on its way to the turn server at `address`, which `granted` waits on. */
function connecting(address: string): net.Socket {
  const separator = address.lastIndexOf(':')
  const port = Number(address.slice(separator + 1))
  if (separator === -1 || !Number.isInteger(port) || port <= 0) {
    const socket = new net.Socket()
    socket.destroy(
      new Error(`thumbjar cannot read the device turn address ${address}.`),
    )
    return socket
  }
  return net.connect({host: address.slice(0, separator), port})
}

/**
 * Resolve once the server hands this connection the turn, and reject when the run is no longer serving
 * turns: a socket that never connects and one the server dropped both end the wait rather than hanging on
 * a turn nobody will hand out.
 */
function granted(socket: net.Socket, address: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (end: () => void) => {
      socket.removeListener('data', onData)
      socket.removeListener('close', onClose)
      socket.removeListener('error', onError)
      end()
    }
    const lost = (reason: string, cause?: Error) =>
      new Error(
        `thumbjar did not get the device turn from the server at ${address}, which \`thumbjar run\` serves while the command runs: ${reason}`,
        cause === undefined ? undefined : {cause},
      )
    // The grant may arrive in pieces; anything that isn't a prefix of it comes from some other service.
    let received = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk])
      const head = GRANTED.subarray(
        0,
        Math.min(received.length, GRANTED.length),
      )
      if (
        received.length > GRANTED.length ||
        !received.subarray(0, head.length).equals(head)
      ) {
        settle(() =>
          reject(
            lost(
              'the server there is not a thumbjar turn server; check the session file',
            ),
          ),
        )
        return
      }
      if (received.length === GRANTED.length) {
        settle(resolve)
      }
    }
    const onClose = () =>
      settle(() => reject(lost('the run stopped serving turns')))
    const onError = (error: Error) =>
      settle(() => reject(lost(error.message, error)))
    socket.on('data', onData)
    socket.once('close', onClose)
    socket.once('error', onError)
  })
}
