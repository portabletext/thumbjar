import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {adb} from '../device/adb.ts'
import {Device} from '../device/u2.ts'
import {closeChrome, type KeyboardPage} from '../gboard/typing.ts'
import {readPageModule} from './page-module.ts'

// Key discovery and dictionary reload both need a connected field that the native tap can focus.
const FIELD = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<textarea id="field" style="width:95vw"></textarea>
<script type="module">
import {connectJar} from './page.js'
const field = document.getElementById('field')
connectJar({field, getText: () => field.value})
</script>`

type Connect = () => Promise<Device>

// Discovery reports a failed close. Dictionary preparation treats cleanup as best effort.
type CloseFailures = 'throw' | 'ignore'

export async function withKeyboardDevices(
  run: (connect: Connect) => Promise<void>,
  closeFailures: CloseFailures,
): Promise<void> {
  const devices: Device[] = []
  let closed: PromiseSettledResult<void>[]
  try {
    await run(async () => {
      const device = await Device.connect()
      devices.push(device)
      return device
    })
  } finally {
    try {
      await closeChrome()
    } finally {
      closed = await Promise.allSettled(devices.map((device) => device.close()))
    }
  }
  // Reached only when the run and Chrome's stop succeeded, so a close failure never hides another one.
  const failed = closed.find((result) => result.status === 'rejected')
  if (closeFailures === 'throw' && failed) {
    throw failed.reason
  }
}

export async function withKeyboardPage(
  run: (page: KeyboardPage, connect: Connect) => Promise<void>,
  closeFailures: CloseFailures,
): Promise<void> {
  const pageModule = readPageModule()
  const server = createServer((request, response) => {
    if (request.url === '/page.js') {
      response.writeHead(200, {'content-type': 'text/javascript'})
      response.end(pageModule)
      return
    }
    response.writeHead(200, {'content-type': 'text/html'})
    response.end(FIELD)
  })
  let reverse: string | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error("thumbjar's private Gboard page could not get a port.")
    }
    // Chrome can retain a tab even after force-stop, and a later server can reuse this port.
    const page = {
      url: `http://localhost:${address.port}/${randomUUID()}`,
      onReverse: (port: string) => {
        reverse = port
      },
    }
    await withKeyboardDevices((connect) => run(page, connect), closeFailures)
  } finally {
    if (reverse !== undefined) {
      await adb(['reverse', '--remove', `tcp:${reverse}`]).catch(() => {})
    }
    server.close()
    server.closeAllConnections()
  }
}
