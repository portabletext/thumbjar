import {mkdtempSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, test, vi} from 'vitest'
import {AdbError, DeviceLost, runStrict} from './adb.ts'
import {Device, HTTPError} from './u2.ts'
import {
  collectArtifacts,
  GUARDED_INSPECTION,
  runAbortable,
  runInspecting,
} from './util.ts'

const device = vi.hoisted(() => {
  let releaseShell!: () => void
  let shellEntered!: () => void
  return {
    shellGate: new Promise<void>((resolve) => {
      releaseShell = resolve
    }),
    shellPending: new Promise<void>((resolve) => {
      shellEntered = resolve
    }),
    releaseShell: () => releaseShell(),
    shellEntered: () => shellEntered(),
    services: [] as string[],
    /** The services asked for while `serviceError` refused them. */
    refused: [] as string[],
    closed: [] as string[],
    pings: 0,
    serviceError: undefined as unknown,
  }
})

vi.mock(import('node:fs'), async (importOriginal) => ({
  ...(await importOriginal()),
  existsSync: () => true,
  readFileSync: (() => Buffer.from('jar')) as never,
}))

vi.mock(import('node:crypto'), async (importOriginal) => ({
  ...(await importOriginal()),
  createHash: (() => ({
    update() {
      return this
    },
    digest: () =>
      '11e167cc063f3f6b3f7ff88a6069944387e58b9a67a5357ca4713c3540fb8e23',
  })) as never,
}))

vi.mock(import('./adb.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  adb: () => Promise.resolve(''),
  deviceShell: async () => {
    device.shellEntered()
    await device.shellGate
    return '11e167cc063f3f6b3f7ff88a6069944387e58b9a67a5357ca4713c3540fb8e23'
  },
  AdbConnection: {
    service: (service: string) => {
      if (device.serviceError !== undefined) {
        device.refused.push(service)
        return Promise.reject(device.serviceError)
      }
      device.services.push(service)
      return Promise.resolve({
        socket: {write() {}, unref() {}, setTimeout() {}},
        stream() {},
        close() {
          device.closed.push(service)
        },
        closed: false,
        readUntil: () =>
          Promise.resolve(
            Buffer.from(
              service === 'exec:screencap -p'
                ? 'png'
                : ++device.pings === 1
                  ? 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nno'
                  : 'HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\npong',
            ),
          ),
      })
    },
  } as never,
}))

describe(Device.connect.name, () => {
  test('an attempt aborted while the jar check is pending opens no connection to the device', async () => {
    const controller = new AbortController()
    const connecting = runAbortable(controller.signal, () => Device.connect())
    await device.shellPending

    controller.abort(new Error('attempt timed out'))
    device.releaseShell()

    await expect(connecting).rejects.toThrow('attempt timed out')
    expect({services: device.services, closed: device.closed}).toEqual({
      services: [],
      closed: [],
    })
  })

  test('under `jar(context).run()`, an adb error whose `message` cannot be read is the error of the start', async () => {
    device.releaseShell()
    const unreadable = Object.defineProperty(
      new AdbError('adb failed'),
      'message',
      {
        get: () => {
          throw new Error('message getter failed')
        },
      },
    )
    device.serviceError = unreadable
    const error = await runInspecting(GUARDED_INSPECTION, () =>
      Device.connect(),
    ).catch((error: unknown) => error)
    device.serviceError = undefined

    expect(error).toBe(unreadable)
  })

  test("under `jar(context).run()`, the adb server's `FAIL` for a lost device on the ping ends the start with it, launching no server", async () => {
    device.releaseShell()
    const answer = new AdbError('device offline')
    answer.serverFailed = true
    device.serviceError = answer
    device.refused = []
    const error = await runStrict(() =>
      runInspecting(GUARDED_INSPECTION, () => Device.connect()),
    ).catch((error: unknown) => error)
    device.serviceError = undefined

    const cause = (error as Error).cause

    expect({
      error,
      cause,
      answer: (cause as Error).cause,
      services: device.refused,
    }).toEqual({
      error: new DeviceLost(
        'the adb server answered FAIL: device offline',
        new HTTPError(
          'Unable to connect to uiautomator2 server: device offline',
        ),
      ),
      cause: new HTTPError(
        'Unable to connect to uiautomator2 server: device offline',
      ),
      answer,
      services: ['tcp:9008'],
    })
  })
})

describe('Device.prototype.screenshot', () => {
  // A device whose server answers `takeScreenshot` with `answer`, without starting one.
  function answering(answer: unknown): Device {
    const connected = Object.create(Device.prototype) as Device
    connected.rpc = () => Promise.resolve(answer)
    return connected
  }

  async function screenshot(connected: Device) {
    const base = join(mkdtempSync(join(tmpdir(), 'thumbjar-u2-')), 'en-foo')
    const recorded: string[] = []
    const error = await collectArtifacts(
      (path) => recorded.push(path),
      () => connected.screenshot(base),
    ).catch((error: unknown) => error)
    return {base, recorded, error}
  }

  test("records the server's JPEG for the current call", async () => {
    const {base, recorded, error} = await screenshot(
      answering(Buffer.from('jpg').toString('base64')),
    )

    expect({
      error,
      recorded,
      // `readFileSync` is mocked for the jar check.
      data: await readFile(`${base}.jpg`, 'utf8'),
    }).toEqual({error: undefined, recorded: [`${base}.jpg`], data: 'jpg'})
  })

  test('records the screencap PNG for the current call when the server has no screenshot', async () => {
    const {base, recorded, error} = await screenshot(answering(''))

    expect({
      error,
      recorded,
      data: await readFile(`${base}.png`, 'utf8'),
    }).toEqual({error: undefined, recorded: [`${base}.png`], data: 'png'})
  })

  test('records nothing when the screencap fallback fails', async () => {
    const refusal = new AdbError('screencap refused')
    device.serviceError = refusal
    const {recorded, error} = await screenshot(answering(''))
    device.serviceError = undefined

    expect({error, recorded}).toEqual({error: refusal, recorded: []})
  })
})
