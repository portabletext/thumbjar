import {readFile} from 'node:fs/promises'
import net from 'node:net'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {AdbError, DeviceLost, runStrict, SocketTimeout} from './adb.ts'
import {
  Device,
  EventWaitTimeout,
  EventWatchLost,
  HTTPError,
  RemoteDisconnected,
} from './u2.ts'

// A uiautomator2 server that replays one tap of the Gboard event probe's second device run
// (`fixtures/gboard-events-*.jsonl`) on Vitest's fake clock. `armEvents` starts recording, `awaitEvents` hands
// out the row's events at their recorded offsets from the tap, and a dump takes as long as the probe's first
// dump that showed the new state took. A dump shows that state only when it started no earlier than that
// dump did, and the keyboard before the tap otherwise.

const JAR_MD5 =
  '11e167cc063f3f6b3f7ff88a6069944387e58b9a67a5357ca4713c3540fb8e23'

/** One tap of the probe: its offsets are milliseconds from the tap, the events' times device uptime. */
type Row = {
  kind: string
  repetition: number
  tapUptimeMs: number
  /** When the probe's first dump that showed the expected state started and ended, if one did. */
  treeSampleStartedMs: number | null
  treeStateMs: number | null
  lastEventMs: number | null
  events: Array<[type: string, eventTime: number, received: number]>
}

/** How long a dump takes when the row says nothing about it. */
const DEFAULT_DUMP_MS = 250

const server = vi.hoisted(() => ({
  row: undefined as Row | undefined,
  before: '',
  after: '',
  /** Each request in order: a JSON-RPC method, `GET /ping` or `launch`. */
  requests: [] as string[],
  /** How many more requests for a method fail over HTTP, each leaving the server dead until it is launched. */
  httpFailures: {} as Record<string, number>,
  alive: true,
  offlineOnPoll: false,
  emptyDumps: 0,
  /** The current token, 0 when nothing is armed, as on a server that just started. */
  token: 0,
  armedAt: undefined as number | undefined,
  tappedAt: undefined as number | undefined,
  /** The taps and swipes the server injected. */
  actions: [] as string[],
  /** Extra milliseconds each request's answer takes on the server side, by method. */
  delays: {} as Record<string, number>,
  /** Methods the server never answers, which the transport timeout has to cut. */
  hangs: new Set<string>(),
  /** How many more `awaitEvents` calls the server answers with an empty batch at the full timeout. */
  longPollHangs: 0,
  /** Methods that run their side effect but whose response is lost on the wire, each left-side lost. */
  responseLost: {} as Record<string, number>,
  /**
   * Methods whose next call drops the TCP connection mid-response. The client sees `RemoteDisconnected`,
   * which is a `ConnectionLost` subclass, as if the peer reset the socket during the request.
   */
  wireDrops: {} as Record<string, number>,
  /** Delegate `AdbConnection.service` to the real transport (for the local-adb tests). */
  useRealAdb: false,
}))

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
    digest: () => JAR_MD5,
  })) as never,
}))

vi.mock(import('./adb.ts'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    adb: () => Promise.resolve(''),
    deviceShell: () => Promise.resolve(JAR_MD5),
    AdbConnection: {
      ...actual.AdbConnection,
      service: (service: string, timeout: number) => {
        if (server.useRealAdb) {
          return actual.AdbConnection.service(service, timeout)
        }
        if (service.startsWith('shell:CLASSPATH=')) {
          server.requests.push('launch')
          server.alive = true
          server.token = 0
          return Promise.resolve(connection(() => Promise.resolve('')))
        }
        let request = ''
        return Promise.resolve({
          ...connection(() => withTransport(timeout, () => answer(request))),
          socket: {
            write(data: string) {
              request = data
            },
            unref() {},
            setTimeout() {},
          },
        })
      },
    } as never,
  }
})

/** Race `run` against the transport timeout in seconds, throwing `SocketTimeout` when the timeout wins. */
async function withTransport<T>(
  timeoutSec: number,
  run: () => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new SocketTimeout('socket timeout')),
      Math.max(0, timeoutSec * 1000),
    )
  })
  try {
    return await Promise.race([run(), timedOut])
  } finally {
    clearTimeout(timer)
  }
}

async function answer(request: string): Promise<string> {
  if (request.startsWith('GET /ping')) {
    server.requests.push('GET /ping')
    if (server.delays['GET /ping']) {
      await advance(server.delays['GET /ping'])
    }
    return response(server.alive ? 'pong' : 'no')
  }
  const {method, params} = JSON.parse(
    request.slice(request.indexOf('\r\n\r\n') + 4),
  ) as {method: string; params: unknown[]}
  server.requests.push(method)
  if (server.offlineOnPoll && method === 'awaitEvents') {
    throw new HTTPError('Unable to connect to uiautomator2 server', {
      cause: Object.assign(new AdbError('device offline'), {
        serverFailed: true,
      }),
    })
  }
  if (!server.alive) {
    throw new HTTPError('Unable to connect to uiautomator2 server')
  }
  if ((server.httpFailures[method] ?? 0) > 0) {
    server.httpFailures[method]!--
    server.alive = false
    throw new HTTPError('Unable to connect to uiautomator2 server')
  }
  if ((server.wireDrops[method] ?? 0) > 0) {
    server.wireDrops[method]!--
    server.alive = false
    throw new RemoteDisconnected(
      'Remote end closed connection without response',
    )
  }
  if (server.hangs.has(method)) {
    await hang()
  }
  if (server.delays[method]) {
    await advance(server.delays[method])
  }
  const value = await rpc(method, params)
  if ((server.responseLost[method] ?? 0) > 0) {
    server.responseLost[method]!--
    server.alive = false
    throw new HTTPError('Unable to connect to uiautomator2 server')
  }
  return response(JSON.stringify(value))
}

/** Never resolves on the fake clock, so the transport timeout is what cuts the call. */
function hang(): Promise<never> {
  return new Promise(() => {})
}

async function rpc(
  method: string,
  params: unknown[],
): Promise<Record<string, unknown>> {
  switch (method) {
    case 'deviceInfo':
      return result({})
    case 'armEvents': {
      server.token = 7_000 + server.requests.length
      server.armedAt = Date.now()
      return result(server.token)
    }
    case 'click':
    case 'swipe': {
      server.tappedAt = Date.now()
      server.actions.push(`${method} ${params.join(',')}`)
      return result(true)
    }
    case 'dumpWindowHierarchy': {
      if (server.emptyDumps > 0) {
        server.emptyDumps--
        return result('')
      }
      const started = sinceTap()
      const row = server.row!
      const lasts =
        row.treeStateMs === null || row.treeSampleStartedMs === null
          ? DEFAULT_DUMP_MS
          : row.treeStateMs - row.treeSampleStartedMs
      await advance(lasts)
      return result(
        row.treeSampleStartedMs !== null && started >= row.treeSampleStartedMs
          ? server.after
          : server.before,
      )
    }
    case 'awaitEvents': {
      const [token, afterSeq, timeoutMs] = params as number[]
      const deadline = Date.now() + timeoutMs!
      if (server.longPollHangs > 0) {
        server.longPollHangs--
        await hang()
      }
      for (;;) {
        if (token !== server.token) {
          return {
            error: {
              code: -32001,
              message: `java.lang.IllegalStateException: events token ${token} is not armed (the server restarted or armEvents was called again)`,
            },
          }
        }
        const received = receivedEvents()
        const newer = received.filter(([seq]) => seq > afterSeq!)
        if (newer.length > 0 || Date.now() >= deadline) {
          return result([received.length, newer])
        }
        const next = recordedEvents()[received.length]
        await advance(Math.min(next?.at ?? Infinity, deadline) - Date.now())
      }
    }
    default:
      throw new Error(`unexpected method ${method}`)
  }
}

/** The row's events, each at the clock time the server receives it. */
function recordedEvents() {
  const origin = server.tappedAt ?? server.armedAt
  if (origin === undefined || server.token === 0) {
    return []
  }
  const row = server.row!
  return row.events.map(([type, eventTime, received], index) => ({
    event: [index + 1, type, eventTime, received] as const,
    at: origin + received - row.tapUptimeMs,
  }))
}

function receivedEvents() {
  return recordedEvents()
    .filter(({at}) => at <= Date.now())
    .map(({event}) => event)
}

function sinceTap(): number {
  return Date.now() - (server.tappedAt ?? server.armedAt ?? Date.now())
}

function advance(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

function result(value: unknown): Record<string, unknown> {
  return {jsonrpc: '2.0', id: 1, result: value}
}

function connection(read: () => Promise<string>) {
  return {
    socket: {write() {}, unref() {}, setTimeout() {}},
    stream() {},
    close() {},
    closed: false,
    readUntil: async () => Buffer.from(await read()),
  }
}

function response(body: string): string {
  return `HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
}

const fixture = (name: string) =>
  readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const fixtureTree = (name: string) =>
  readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')
const rows = async (language: 'en' | 'ja'): Promise<Row[]> =>
  (await fixture(`gboard-events-${language}.jsonl`))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Row)

const TREES = {
  en: {
    before: await fixtureTree('en-keyboard.xml'),
    after: await fixtureTree('en-symbols.xml'),
  },
  ja: {
    before: await fixtureTree('ja-keyboard.xml'),
    after: await fixtureTree('ja-rich-symbols.xml'),
  },
}

/** Whether the dump shows the tree after the tap: the symbols, which the keyboard before it lacks. */
const shown = (xml: string) =>
  xml.includes('key_pos_back_to_prime') ? 'shown' : undefined

/** The milliseconds between a dump and the next, as the replay plays it. */
function dumpMs(row: Row): number {
  return row.treeStateMs === null || row.treeSampleStartedMs === null
    ? DEFAULT_DUMP_MS
    : row.treeStateMs - row.treeSampleStartedMs
}

function replay(language: 'en' | 'ja', row: Row): void {
  server.row = row
  server.before = TREES[language].before
  server.after = TREES[language].after
  server.armedAt = undefined
  server.tappedAt = undefined
  server.actions = []
  server.requests = []
}

/** Run `wait`, letting the fake clock run, and return what it resolves or rejects with and when, from the tap. */
async function timed<T>(
  wait: () => Promise<T>,
): Promise<{value?: T; error?: unknown; ms: number}> {
  const settled = wait().then(
    (value) => ({value, ms: sinceTap()}),
    (error: unknown) => ({error, ms: sinceTap()}),
  )
  await vi.runAllTimersAsync()
  return settled
}

const label = (language: string, row: Row) =>
  `${language} ${row.kind} ${row.repetition}`

beforeEach(() => {
  vi.useFakeTimers()
  server.httpFailures = {}
  server.alive = true
  server.offlineOnPoll = false
  server.emptyDumps = 0
  server.token = 0
  server.delays = {}
  server.hangs = new Set()
  server.longPollHangs = 0
  server.responseLost = {}
  server.wireDrops = {}
  server.useRealAdb = false
})

describe(Device.prototype.afterTap.name, () => {
  test.each(['en', 'ja'] as const)(
    'every %s tap in which the probe saw the new state resolves within one dump after the probe first saw it',
    async (language) => {
      const device = await Device.connect()
      const late: string[] = []
      for (const row of await rows(language)) {
        if (row.treeStateMs === null) {
          continue
        }
        replay(language, row)
        const {value, error, ms} = await timed(() =>
          device.afterTap(label(language, row), [85, 1885], shown),
        )
        if (error !== undefined || value?.value !== 'shown') {
          late.push(`${label(language, row)}: ${String(error)}`)
        } else if (ms > row.treeStateMs + dumpMs(row)) {
          late.push(
            `${label(language, row)}: at +${ms} ms, state at +${row.treeStateMs}`,
          )
        }
      }

      expect(late).toEqual([])
    },
  )

  test("the Japanese symbol panel's tab change resolves when the tree shows it, before Gboard's callbacks stop", async () => {
    const device = await Device.connect()
    const resolved: string[] = []
    const beforeLastCallback: string[] = []
    let longTails = 0
    for (const row of await rows('ja')) {
      if (row.kind !== 'rich-symbol-tab') {
        continue
      }
      replay('ja', row)
      const {ms} = await timed(() =>
        device.afterTap(label('ja', row), [565, 1249], shown),
      )
      resolved.push(
        `${label('ja', row)}: within a dump of the tree: ${ms <= row.treeStateMs! + dumpMs(row)}`,
      )
      // The taps whose callbacks run on for over a second after the tree changed.
      if (row.lastEventMs! > row.treeStateMs! + 1000) {
        longTails++
        beforeLastCallback.push(
          `${label('ja', row)}: before the last callback: ${ms < row.lastEventMs!}`,
        )
      }
    }

    expect({resolved, beforeLastCallback}).toEqual({
      resolved: resolved.map((line) => line.replace(/\w+$/, 'true')),
      beforeLastCallback: beforeLastCallback.map((line) =>
        line.replace(/\w+$/, 'true'),
      ),
    })
    expect(longTails).toBeGreaterThan(0)
  })

  test('the Japanese Shift-off taps, whose new state the probe never saw, time out with the count and offset of the events', async () => {
    const device = await Device.connect()
    const BOUND_MS = 3000
    const timeouts: Array<{
      row: string
      message: string
      events: number
      lastEventMs: number | undefined
      ms: number
      // The count and offset computed from the fixture row, not from the implementation's message.
      expectedEvents: number
      expectedLastEventMs: number | undefined
    }> = []
    for (const row of await rows('ja')) {
      if (row.kind !== 'shift-off') {
        continue
      }
      replay('ja', row)
      const {error, ms} = await timed(() =>
        device.afterTap(label('ja', row), [85, 2040], () => undefined, {
          timeoutMs: BOUND_MS,
        }),
      )
      // Only events whose recorded offset from the tap falls within the bound count.
      const within = row.events.filter(
        ([, , received]) => received - row.tapUptimeMs <= BOUND_MS,
      )
      const expectedEvents = within.length
      const expectedLastEventMs =
        within.length === 0
          ? undefined
          : within[within.length - 1]![2] - row.tapUptimeMs
      const failure = error as EventWaitTimeout
      timeouts.push({
        row: label('ja', row),
        message: String(failure.message).split(', labels: ')[0]!,
        events: failure.events,
        lastEventMs: failure.lastEventMs,
        ms,
        expectedEvents,
        expectedLastEventMs,
      })
    }

    for (const row of timeouts) {
      expect(row.ms, row.row).toEqual(BOUND_MS)
      expect(row.events, `${row.row} events`).toEqual(row.expectedEvents)
      // Events that arrive during a dump are known only when it ends, so the offset can be a dump late.
      if (row.expectedLastEventMs === undefined) {
        expect(row.lastEventMs, `${row.row} lastEventMs`).toBeUndefined()
      } else {
        expect(
          row.lastEventMs,
          `${row.row} lastEventMs`,
        ).toBeGreaterThanOrEqual(row.expectedLastEventMs)
        expect(row.lastEventMs, `${row.row} lastEventMs`).toBeLessThanOrEqual(
          row.expectedLastEventMs + DEFAULT_DUMP_MS,
        )
      }
    }

    expect(timeouts[0]?.message).toEqual(
      'ja shift-off 1: Gboard did not reach the expected state within 3000 ms of the tap (2 Gboard events, last at +250 ms)',
    )
  })

  test("the timeout names the labels of Gboard's keys in the last dump", async () => {
    const device = await Device.connect()
    const row = (await rows('ja')).find((each) => each.kind === 'shift-off')!
    replay('ja', row)

    const {error} = await timed(() =>
      device.afterTap('ja shift-off', [85, 2040], () => undefined),
    )

    const message = String((error as Error).message)
    expect({
      labels: message
        .slice(message.indexOf(', labels: ['))
        .startsWith(", labels: ['"),
      layoutKey: message.includes("'アルファベット入力キーボード'"),
    }).toEqual({labels: true, layoutKey: true})
    expect({
      events: (error as EventWaitTimeout).events,
      lastEventMs: (error as EventWaitTimeout).lastEventMs,
    }).toEqual({events: 2, lastEventMs: 250})
  })

  test('a tap that raises no Gboard event times out saying the tap was probably lost', async () => {
    const device = await Device.connect()
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', {
      ...row,
      events: [],
      treeSampleStartedMs: null,
      treeStateMs: null,
    })

    const {error, ms} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect({
      error,
      name: (error as Error).name,
      events: (error as EventWaitTimeout).events,
      ms,
      actions: server.actions,
    }).toEqual({
      error: new EventWaitTimeout(
        'en letter: no Gboard accessibility event within 3000 ms of the tap, so the tap was probably lost',
      ),
      name: 'EventWaitTimeout',
      events: 0,
      ms: 3000,
      actions: ['click 85,1885'],
    })
  })

  test('events Gboard raised before the first wait are returned', async () => {
    const device = await Device.connect()
    // The letter's first callback lands 18 ms after the tap, during the first dump.
    const row = (await rows('en')).find(
      (each) => each.kind === 'letter' && each.repetition === 1,
    )!
    replay('en', row)

    const {value} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect(value?.events[0]).toEqual({
      seq: 1,
      type: 'TYPE_WINDOW_CONTENT_CHANGED',
      eventTime: 145455,
      received: 145457,
    })
    expect(value?.events.map(({seq}) => seq)).toEqual(
      value?.events.map((_, index) => index + 1),
    )
  })

  test('a state the first dump already shows returns that dump without waiting for events', async () => {
    const device = await Device.connect()
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', {...row, treeSampleStartedMs: 0, treeStateMs: 40})

    const {value, ms} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect({
      value: value?.value,
      xml: value?.xml === TREES.en.after,
      ms,
      requests: server.requests,
    }).toEqual({
      value: 'shown',
      xml: true,
      ms: 40,
      requests: ['armEvents', 'click', 'dumpWindowHierarchy'],
    })
  })

  test('a server restart between the arm and the wait loses the watch, and the tap is not repeated', async () => {
    const device = await Device.connect()
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', row)
    server.httpFailures = {dumpWindowHierarchy: 1}

    const {error} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect({
      error,
      name: (error as Error).name,
      actions: server.actions,
      armed: server.requests.filter((method) => method === 'armEvents'),
    }).toEqual({
      error: new EventWatchLost(
        'en letter: the uiautomator2 server restarted after the tap, so its Gboard events are lost. The tap may have landed, so it is not repeated.',
      ),
      name: 'EventWatchLost',
      actions: ['click 85,1885'],
      armed: ['armEvents'],
    })
  })

  test('a tap whose connection drops loses the watch without tapping again', async () => {
    const device = await Device.connect()
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', row)
    server.httpFailures = {click: 1}

    const {error} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect({
      error,
      requests: server.requests,
    }).toEqual({
      error: new EventWatchLost(
        'en letter: the uiautomator2 server restarted after the tap, so its Gboard events are lost. The tap may have landed, so it is not repeated.',
      ),
      requests: ['armEvents', 'click'],
    })
  })

  test('a token the server no longer knows during the wait loses the watch', async () => {
    const device = await Device.connect()
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', row)
    server.delays = {awaitEvents: 1}
    setTimeout(() => {
      server.token = 0
    }, dumpMs(row))

    const {error} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect({
      error,
      actions: server.actions,
    }).toEqual({
      error: new EventWatchLost(
        'en letter: the uiautomator2 server restarted after the tap, so its Gboard events are lost. The tap may have landed, so it is not repeated.',
      ),
      actions: ['click 85,1885'],
    })
  })

  test('a tap that lands but whose response is lost on the wire loses the watch, without tapping again', async () => {
    // The server records the injection, then its HTTP response never reaches us. `#eventWait` must not
    // repeat the click.
    const device = await Device.connect()
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', row)
    server.responseLost = {click: 1}

    const {error} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect({
      error,
      actions: server.actions,
      clicks: server.requests.filter((method) => method === 'click'),
    }).toEqual({
      error: new EventWatchLost(
        'en letter: the uiautomator2 server restarted after the tap, so its Gboard events are lost. The tap may have landed, so it is not repeated.',
      ),
      actions: ['click 85,1885'],
      clicks: ['click'],
    })
  })
})

// Every row drives one `afterTap` under `timeoutMs = BOUND_MS` and verifies, as one row of the same
// table, the error class, a load-bearing phrase of the message, the event count after the drain, whether
// labels appear in the message, whether the server saw the click, and whether the next RPC restarts it.
describe('event wait failure contract (/workspace/reviews/thumbjar/event-waits/failure-contract.md)', () => {
  const BOUND_MS = 1000
  // Longer than `BOUND_MS`, so the delayed method's response lands after the deadline fires.
  const OVER_BOUND_MS = BOUND_MS + 2000
  type StepName = 'arm' | 'action' | 'dump' | 'poll'
  type CauseName = 'deadline' | 'connection-lost'
  // What the row claims about the resolved failure.
  type Expected = {
    errorName: 'EventWaitTimeout' | 'EventWatchLost'
    phrase: string
    events: number
    labelsInMessage: boolean
    clicksSent: number
    nextCallRestarts: boolean
  }
  type FixtureEvent = [type: string, eventTime: number, received: number]
  type RowDef = {
    step: StepName
    cause: CauseName
    // What the server plays back after the first `armEvents` on top of the empty default: timed events
    // Gboard records, a method the mock HTTP-fails once, a method whose next call drops the TCP
    // connection mid-response, and a per-method server-side delay.
    setup?: {
      events?: FixtureEvent[]
      httpFailures?: Record<string, number>
      wireDrops?: Record<string, number>
      delays?: Record<string, number>
    }
    expected: Expected
  }

  const ROWS: RowDef[] = [
    {
      step: 'arm',
      cause: 'deadline',
      setup: {delays: {armEvents: OVER_BOUND_MS}},
      expected: {
        errorName: 'EventWaitTimeout',
        phrase: `no event watch was armed within ${BOUND_MS} ms`,
        events: 0,
        labelsInMessage: false,
        clicksSent: 0,
        nextCallRestarts: false,
      },
    },
    {
      step: 'arm',
      cause: 'connection-lost',
      setup: {httpFailures: {armEvents: 1}},
      expected: {
        errorName: 'EventWatchLost',
        phrase: 'restarted after the arm',
        events: 0,
        labelsInMessage: false,
        clicksSent: 0,
        nextCallRestarts: true,
      },
    },
    {
      step: 'action',
      cause: 'deadline',
      setup: {delays: {click: OVER_BOUND_MS}},
      expected: {
        errorName: 'EventWaitTimeout',
        phrase: `no Gboard accessibility event within ${BOUND_MS} ms of the tap, so the tap was probably lost`,
        events: 0,
        labelsInMessage: false,
        clicksSent: 1,
        nextCallRestarts: false,
      },
    },
    {
      step: 'action',
      cause: 'connection-lost',
      setup: {httpFailures: {click: 1}},
      expected: {
        errorName: 'EventWatchLost',
        phrase: 'restarted after the tap',
        events: 0,
        labelsInMessage: false,
        clicksSent: 1,
        nextCallRestarts: true,
      },
    },
    {
      // The dump itself runs past the deadline, which drags the whole wait past it; one event was
      // recorded during that dump, so the drain picks it up and the timeout quotes the last XML.
      step: 'dump',
      cause: 'deadline',
      setup: {
        events: [['TYPE_WINDOW_CONTENT_CHANGED', 500, 500]],
        delays: {dumpWindowHierarchy: OVER_BOUND_MS},
      },
      expected: {
        errorName: 'EventWaitTimeout',
        phrase: `Gboard did not reach the expected state within ${BOUND_MS} ms of the tap`,
        events: 1,
        labelsInMessage: true,
        clicksSent: 1,
        nextCallRestarts: false,
      },
    },
    {
      step: 'dump',
      cause: 'connection-lost',
      setup: {httpFailures: {dumpWindowHierarchy: 1}},
      expected: {
        errorName: 'EventWatchLost',
        phrase: 'restarted after the tap',
        events: 0,
        labelsInMessage: false,
        clicksSent: 1,
        nextCallRestarts: true,
      },
    },
    {
      // No events and no state-change dump: the first poll waits out the deadline, with the drain picking
      // up nothing.
      step: 'poll',
      cause: 'deadline',
      expected: {
        errorName: 'EventWaitTimeout',
        phrase: `no Gboard accessibility event within ${BOUND_MS} ms of the tap, so the tap was probably lost`,
        events: 0,
        labelsInMessage: false,
        clicksSent: 1,
        nextCallRestarts: false,
      },
    },
    {
      // A `RemoteDisconnected` (a `ConnectionLost` subclass) from the long poll: the TCP connection
      // drops mid-response. Before the contract this surfaced as the transport's own error class.
      step: 'poll',
      cause: 'connection-lost',
      setup: {wireDrops: {awaitEvents: 1}},
      expected: {
        errorName: 'EventWatchLost',
        phrase: 'restarted after the tap',
        events: 0,
        labelsInMessage: false,
        clicksSent: 1,
        nextCallRestarts: true,
      },
    },
  ]

  for (const row of ROWS) {
    test(`${row.step} + ${row.cause}: ${row.expected.errorName}`, async () => {
      const device = await Device.connect()
      const fixtureRow = (await rows('en')).find(
        (each) => each.kind === 'letter',
      )!
      // The test's row owns every event; `treeStateMs = null` ensures no dump answers with the after tree,
      // so the loop never resolves and each row ends on its promised failure or the bound.
      const tapUptime = fixtureRow.tapUptimeMs
      const relocated = (row.setup?.events ?? []).map(
        ([type, eventTime, received]) =>
          [type, tapUptime + eventTime, tapUptime + received] as FixtureEvent,
      )
      replay('en', {
        ...fixtureRow,
        events: relocated,
        treeSampleStartedMs: null,
        treeStateMs: null,
      })
      server.httpFailures = {...(row.setup?.httpFailures ?? {})}
      server.wireDrops = {...(row.setup?.wireDrops ?? {})}
      server.delays = {...(row.setup?.delays ?? {})}

      const {error} = await timed(() =>
        device.afterTap('en letter', [85, 1885], shown, {
          timeoutMs: BOUND_MS,
        }),
      )
      expect(server.requests).not.toContain('launch')
      if (row.cause === 'connection-lost') {
        const next = await timed(() => device.info())
        expect(next.value).toEqual({})
      }

      const failure = error as EventWaitTimeout | EventWatchLost
      const message = String(failure.message)
      const labelsMatch = /, labels: (\[[^\]]*\])/.exec(message)
      const actual: Expected = {
        errorName: failure.name as Expected['errorName'],
        phrase: row.expected.phrase,
        events: failure instanceof EventWaitTimeout ? failure.events : 0,
        labelsInMessage: labelsMatch !== null && labelsMatch[1] !== '[]',
        clicksSent: server.requests.filter((method) => method === 'click')
          .length,
        nextCallRestarts: server.requests.includes('launch'),
      }

      expect({
        ...actual,
        messageIncludesPhrase: message.includes(row.expected.phrase),
      }).toEqual({
        ...row.expected,
        messageIncludesPhrase: true,
      })
    })
  }

  test('close after a lost watch sends no restart to adb', async () => {
    const device = await Device.connect()
    replay(
      'en',
      (await rows('en')).find((row) => row.kind === 'letter')!,
    )
    server.httpFailures = {click: 1}
    server.delays = {'GET /ping': 100}
    let requestsAtClose = 0

    const {error} = await timed(async () => {
      try {
        await device.afterTap('en letter', [85, 1885], shown)
      } finally {
        await device.close()
        requestsAtClose = server.requests.length
      }
    })

    expect(error).toBeInstanceOf(EventWatchLost)
    expect(server.requests.slice(requestsAtClose)).not.toContain('launch')

    const next = await timed(() => device.info())
    expect(next.error).toBeInstanceOf(HTTPError)
    expect(server.requests).not.toContain('launch')
  })

  test('device offline during the poll gives DeviceLost in a strict call', async () => {
    const device = await Device.connect()
    replay(
      'en',
      (await rows('en')).find((row) => row.kind === 'letter')!,
    )
    server.offlineOnPoll = true

    const {error} = await timed(() =>
      runStrict(() => device.afterTap('en letter', [85, 1885], shown)),
    )

    expect(error).toBeInstanceOf(DeviceLost)
    expect(error).toHaveProperty(
      'message',
      'the adb server answered FAIL: device offline',
    )
    expect(server.requests).not.toContain('launch')
  })

  test('an empty first dump is retried and returns the changed keyboard', async () => {
    const device = await Device.connect()
    const row = (await rows('en')).find((row) => row.kind === 'letter')!
    replay('en', {
      ...row,
      events: [],
      treeSampleStartedMs: 0,
      treeStateMs: DEFAULT_DUMP_MS,
    })
    server.emptyDumps = 1

    const {value} = await timed(() =>
      device.afterTap('en letter', [85, 1885], shown),
    )

    expect(value?.value).toEqual('shown')
    expect(value?.xml === server.after).toBe(true)
    expect(server.requests).toEqual([
      'armEvents',
      'click',
      'dumpWindowHierarchy',
      'dumpWindowHierarchy',
    ])
  })
})

describe(Device.prototype.afterSwipe.name, () => {
  test('swipes once after arming and resolves on the dump after the events', async () => {
    const device = await Device.connect()
    const row = (await rows('ja')).find(
      (each) => each.kind === 'rich-symbol-tab',
    )!
    replay('ja', row)

    const {value} = await timed(() =>
      device.afterSwipe(
        'ja grid',
        {from: [540, 2000], to: [540, 1800], duration: 0.4},
        shown,
      ),
    )

    expect({
      value: value?.value,
      requests: server.requests.slice(0, 2),
      actions: server.actions,
    }).toEqual({
      value: 'shown',
      requests: ['armEvents', 'swipe'],
      actions: ['swipe 540,2000,540,1800,80'],
    })
  })

  test('a swipe that raises no Gboard event times out saying the swipe was probably lost', async () => {
    const device = await Device.connect()
    const row = (await rows('ja')).find(
      (each) => each.kind === 'rich-symbol-tab',
    )!
    replay('ja', {
      ...row,
      events: [],
      treeSampleStartedMs: null,
      treeStateMs: null,
    })

    const {error} = await timed(() =>
      device.afterSwipe(
        'ja grid',
        {from: [540, 2000], to: [540, 1800], duration: 0.4},
        shown,
        {timeoutMs: 1000},
      ),
    )

    expect(error).toEqual(
      new EventWaitTimeout(
        'ja grid: no Gboard accessibility event within 1000 ms of the swipe, so the swipe was probably lost',
      ),
    )
  })

  test('a server restart between the arm and the wait loses the watch, and the swipe is not repeated', async () => {
    const device = await Device.connect()
    const row = (await rows('ja')).find(
      (each) => each.kind === 'rich-symbol-tab',
    )!
    replay('ja', row)
    server.httpFailures = {dumpWindowHierarchy: 1}

    const {error} = await timed(() =>
      device.afterSwipe(
        'ja grid',
        {from: [540, 2000], to: [540, 1800], duration: 0.4},
        shown,
      ),
    )

    expect({
      error,
      actions: server.actions,
      armed: server.requests.filter((method) => method === 'armEvents'),
    }).toEqual({
      error: new EventWatchLost(
        'ja grid: the uiautomator2 server restarted after the swipe, so its Gboard events are lost. The swipe may have landed, so it is not repeated.',
      ),
      actions: ['swipe 540,2000,540,1800,80'],
      armed: ['armEvents'],
    })
  })
})

describe(Device.prototype.watch.name, () => {
  test('waits for the state without tapping', async () => {
    const device = await Device.connect()
    // The kanji candidate that shows after the kana, replayed from the arm.
    const row = (await rows('ja')).find((each) => each.kind === 'letter')!
    replay('ja', row)

    const {value} = await timed(() => device.watch('ja candidate', shown))

    expect({value: value?.value, actions: server.actions}).toEqual({
      value: 'shown',
      actions: [],
    })
  })

  test('a watch that sees no Gboard event times out without blaming a lost tap', async () => {
    const device = await Device.connect()
    const row = (await rows('ja')).find((each) => each.kind === 'letter')!
    replay('ja', {
      ...row,
      events: [],
      treeSampleStartedMs: null,
      treeStateMs: null,
    })

    const {error} = await timed(() =>
      device.watch('ja candidate', shown, {timeoutMs: 2000}),
    )

    expect({
      error: error instanceof EventWaitTimeout,
      message: String((error as Error).message).split(', labels: ')[0],
    }).toEqual({
      error: true,
      message:
        'ja candidate: Gboard did not reach the expected state within 2000 ms (0 Gboard events)',
    })
  })

  test('a server restart between the arm and the wait loses the watch, naming the arm, with no action to repeat', async () => {
    const device = await Device.connect()
    const row = (await rows('ja')).find((each) => each.kind === 'letter')!
    replay('ja', row)
    server.httpFailures = {dumpWindowHierarchy: 1}

    const {error} = await timed(() => device.watch('ja candidate', shown))

    expect({error, actions: server.actions}).toEqual({
      error: new EventWatchLost(
        'ja candidate: the uiautomator2 server restarted after the arm, so its Gboard events are lost.',
      ),
      actions: [],
    })
  })
})

describe(Device.prototype.awaitEvents.name, () => {
  test('returns the newest seq and each newer event', async () => {
    const device = await Device.connect()
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', row)
    const token = await device.armEvents('com.google.android.inputmethod.latin')

    const {value} = await timed(() => device.awaitEvents(token, 0, 3000))

    expect(value).toEqual({
      seq: 1,
      events: [
        {
          seq: 1,
          type: 'TYPE_WINDOW_CONTENT_CHANGED',
          eventTime: 145455,
          received: 145457,
        },
      ],
    })
  })

  test('a quiet wait with elapsed deadline and one uninterrupted empty 1 s closes after a burst of more than ten batches then silence', async () => {
    // Fifteen events, 100 ms apart, then nothing: the batch-counting implementation (ten awaits, each
    // consumed by one event) would exhaust its budget before the silence; an elapsed-time deadline with a
    // single empty 1 s wait inside it closes on the silence that follows the burst.
    const device = await Device.connect()
    const BURST = 15
    const INTERVAL_MS = 100
    const row = (await rows('en')).find((each) => each.kind === 'letter')!
    replay('en', {
      ...row,
      events: Array.from(
        {length: BURST},
        (_, i) =>
          [
            'TYPE_WINDOW_CONTENT_CHANGED',
            1_000_000 + i * INTERVAL_MS,
            1_000_000 + i * INTERVAL_MS,
          ] as [string, number, number],
      ),
      tapUptimeMs: 1_000_000,
      treeSampleStartedMs: null,
      treeStateMs: null,
    })
    const token = await device.armEvents(GBOARD)

    const started = Date.now()
    const closed = (async () => {
      const deadline = Date.now() + 10_000
      let seq = 0
      let batches = 0
      for (;;) {
        const remaining = deadline - Date.now()
        if (remaining < 1000) {
          throw new Error('quiet wait exceeded 10 s elapsed')
        }
        const batch = await device.awaitEvents(token, seq, 1000)
        batches++
        if (batch.events.length === 0) {
          return {batches, ms: Date.now() - started}
        }
        seq = batch.seq
      }
    })()
    await vi.runAllTimersAsync()
    const {batches, ms} = await closed

    // All BURST batches drained plus the one empty window that closes the wait.
    expect(batches).toBeGreaterThan(BURST)
    // Last event lands at (BURST-1)*INTERVAL_MS; the empty 1 s wait closes 1000 ms after.
    expect(ms).toBeGreaterThanOrEqual((BURST - 1) * INTERVAL_MS + 1000)
    expect(ms).toBeLessThan(10_000)
  })
})

const GBOARD = 'com.google.android.inputmethod.latin'

describe(`${Device.prototype.afterTap.name} against a local adb server`, () => {
  // These tests go through the real adb transport in `./adb.ts` against a local TCP server that speaks
  // enough of the adb protocol for the HTTP pipe: `host:transport-any` + `tcp:9008` both answered with
  // `OKAY`, and then HTTP bytes flow through. The server's delays live in real time, so each case
  // measures how long `afterTap` takes to reject with `EventWaitTimeout` after the 3000 ms bound.

  let fakeAdb: FakeAdbServer
  let originalHost: string | undefined
  let originalPort: string | undefined

  beforeEach(async () => {
    vi.useRealTimers()
    server.useRealAdb = true
    fakeAdb = await startFakeAdb()
    originalHost = process.env.ANDROID_ADB_SERVER_HOST
    originalPort = process.env.ANDROID_ADB_SERVER_PORT
    process.env.ANDROID_ADB_SERVER_HOST = '127.0.0.1'
    process.env.ANDROID_ADB_SERVER_PORT = String(fakeAdb.port)
  })

  afterEach(async () => {
    await fakeAdb.close()
    if (originalHost === undefined) {
      delete process.env.ANDROID_ADB_SERVER_HOST
    } else {
      process.env.ANDROID_ADB_SERVER_HOST = originalHost
    }
    if (originalPort === undefined) {
      delete process.env.ANDROID_ADB_SERVER_PORT
    } else {
      process.env.ANDROID_ADB_SERVER_PORT = originalPort
    }
  })

  test('a slow handshake followed by a slow click response ends the wait at the 3000 ms bound', async () => {
    // Each adb service (`host:transport-any`, `tcp:9008`) answers `OKAY` after 1100 ms, and the click
    // response arrives 2000 ms after that. The 2200 ms handshake plus the 2000 ms body add up to 4200 ms,
    // well past the 3000 ms bound. Before the fix the inactivity-based transport timeout did nothing to
    // stop it; the deadline abort now cuts the wait at 3000 ms.
    fakeAdb.handshakeDelayMs = 1100
    fakeAdb.handshakeDelaySkip = 2
    fakeAdb.scriptRpc('armEvents', 7001)
    fakeAdb.scriptRpc('click', true, {responseDelayMs: 2000})
    fakeAdb.hangRpc('dumpWindowHierarchy')
    const device = await Device.connect()

    const start = Date.now()
    const error = await device
      .afterTap('en handshake', [1, 2], () => undefined, {timeoutMs: 3000})
      .catch((error: unknown) => error)
    const elapsed = Date.now() - start

    expect((error as Error).name).toEqual('EventWaitTimeout')
    expect(elapsed).toBeGreaterThanOrEqual(2900)
    expect(elapsed).toBeLessThanOrEqual(3400)
    expect(fakeAdb.rpcRequests.filter((m) => m === 'click').length).toEqual(1)
  })

  test('a click whose response trickles past the deadline is cut at 3000 ms as an EventWaitTimeout', async () => {
    fakeAdb.scriptRpc('armEvents', 7002)
    // The click handshake answers and the server starts the HTTP response with `Content-Length: 10000`,
    // then feeds one byte every 200 ms. The inactivity timer never fires because bytes keep arriving. Only
    // the absolute deadline can cut it, and it must do so at 3000 ms.
    fakeAdb.trickleRpc('click')
    const device = await Device.connect()

    const start = Date.now()
    const error = await device
      .afterTap('en slow-click', [10, 20], () => undefined, {timeoutMs: 3000})
      .catch((error: unknown) => error)
    const elapsed = Date.now() - start

    expect((error as Error).name).toEqual('EventWaitTimeout')
    expect(elapsed).toBeGreaterThanOrEqual(2900)
    expect(elapsed).toBeLessThanOrEqual(3400)
    expect(fakeAdb.rpcRequests.filter((m) => m === 'click').length).toEqual(1)
  })

  test('a partial response that trickles one byte at a time past the deadline is cut at 3000 ms', async () => {
    fakeAdb.scriptRpc('armEvents', 7003)
    fakeAdb.scriptRpc('click', true)
    // The dump writes `Content-Length: 10000` in the headers, then one byte every 200 ms forever. Without
    // the deadline the client would wait for the rest.
    fakeAdb.trickleRpc('dumpWindowHierarchy')
    const device = await Device.connect()

    const start = Date.now()
    const error = await device
      .afterTap('en partial', [30, 40], () => undefined, {timeoutMs: 3000})
      .catch((error: unknown) => error)
    const elapsed = Date.now() - start

    expect((error as Error).name).toEqual('EventWaitTimeout')
    expect(elapsed).toBeGreaterThanOrEqual(2900)
    expect(elapsed).toBeLessThanOrEqual(3400)
  })

  test('a lost watch reports EventWatchLost without waiting for a slow server restart', async () => {
    // A restart would have to poll /ping, which takes longer than the wait's deadline.
    fakeAdb.scriptRpc('armEvents', 7004)
    fakeAdb.scriptRpc('click', true)
    fakeAdb.scriptHttp('dumpWindowHierarchy', 500, 'HTTP 500')
    fakeAdb.pingDelayMs = 4000
    const device = await Device.connect()

    const start = Date.now()
    const error = await device
      .afterTap('en slow-recovery', [50, 60], () => undefined, {
        timeoutMs: 3000,
      })
      .catch((error: unknown) => error)
    const elapsed = Date.now() - start

    expect((error as Error).name).toEqual('EventWatchLost')
    expect(elapsed).toBeLessThanOrEqual(500)
  })
})

type FakeAdbServer = {
  port: number
  close: () => Promise<void>
  rpcRequests: string[]
  handshakeDelayMs: number
  /**
   * Skip the handshake delay on the first `handshakeDelaySkip` connections. The `Device.connect` ping and
   * the arm each open one; set it so the delay only starts biting the action or the dump.
   */
  handshakeDelaySkip: number
  pingDelayMs: number
  scriptRpc: (
    method: string,
    result: unknown,
    options?: {responseDelayMs?: number},
  ) => void
  scriptHttp: (method: string, status: number, body: string) => void
  hangRpc: (method: string) => void
  trickleRpc: (method: string) => void
}

type Script =
  | {kind: 'rpc'; result: unknown; responseDelayMs: number}
  | {kind: 'http'; status: number; body: string}
  | {kind: 'hang'}
  | {kind: 'trickle'}

/**
 * A TCP server that speaks enough of the adb protocol for the uiautomator2 HTTP pipe: two handshakes
 * (`host:transport-any` + `tcp:9008`) each answered with `OKAY`, then bridges the connection to a
 * per-method script for `/jsonrpc/0` or a `pong` for `GET /ping`.
 */
async function startFakeAdb(): Promise<FakeAdbServer> {
  const scripts: Record<string, Script> = {}
  const rpcRequests: string[] = []
  const sockets = new Set<net.Socket>()
  const timers = new Set<
    ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>
  >()
  let connections = 0
  const api: FakeAdbServer = {
    port: 0,
    close: async () => {},
    rpcRequests,
    handshakeDelayMs: 0,
    handshakeDelaySkip: 0,
    pingDelayMs: 0,
    scriptRpc: (method, result, options) => {
      scripts[method] = {
        kind: 'rpc',
        result,
        responseDelayMs: options?.responseDelayMs ?? 0,
      }
    },
    scriptHttp: (method, status, body) => {
      scripts[method] = {kind: 'http', status, body}
    },
    hangRpc: (method) => {
      scripts[method] = {kind: 'hang'}
    },
    trickleRpc: (method) => {
      scripts[method] = {kind: 'trickle'}
    },
  }
  const tcpServer = net.createServer((socket) => {
    const index = connections++
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
    void handleAdbClient(socket, index, api, scripts, timers).catch(() => {
      socket.destroy()
    })
  })
  await new Promise<void>((resolve) =>
    tcpServer.listen(0, '127.0.0.1', resolve),
  )
  api.port = (tcpServer.address() as net.AddressInfo).port
  api.close = async () => {
    for (const timer of timers) {
      clearInterval(timer as ReturnType<typeof setInterval>)
      clearTimeout(timer as ReturnType<typeof setTimeout>)
    }
    for (const socket of sockets) {
      socket.destroy()
    }
    await new Promise<void>((resolve) => tcpServer.close(() => resolve()))
  }
  return api
}

async function handleAdbClient(
  socket: net.Socket,
  connectionIndex: number,
  api: FakeAdbServer,
  scripts: Record<string, Script>,
  timers: Set<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>>,
): Promise<void> {
  let buffer = Buffer.alloc(0)
  let pending: ((chunk: Buffer) => void) | undefined
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    if (pending && buffer.length > 0) {
      const take = pending
      pending = undefined
      const data = buffer
      buffer = Buffer.alloc(0)
      take(data)
    }
  })
  const awaitChunk = () =>
    new Promise<Buffer>((resolve) => {
      if (buffer.length > 0) {
        const data = buffer
        buffer = Buffer.alloc(0)
        resolve(data)
      } else {
        pending = resolve
      }
    })
  const readBytes = async (length: number): Promise<Buffer> => {
    let got = Buffer.alloc(0)
    while (got.length < length) {
      const chunk = await awaitChunk()
      got = Buffer.concat([got, chunk])
    }
    if (got.length > length) {
      buffer = Buffer.concat([got.subarray(length), buffer])
    }
    return got.subarray(0, length)
  }
  const readFrame = async (): Promise<string> => {
    const head = await readBytes(4)
    const length = parseInt(head.toString('latin1'), 16)
    return (await readBytes(length)).toString('latin1')
  }
  const delay = (ms: number) =>
    new Promise<void>((resolve) => {
      if (ms <= 0) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        timers.delete(timer)
        resolve()
      }, ms)
      timers.add(timer)
    })
  // Two handshakes.
  const handshakeDelayMs =
    connectionIndex >= api.handshakeDelaySkip ? api.handshakeDelayMs : 0
  await readFrame()
  await delay(handshakeDelayMs)
  if (socket.destroyed) {
    return
  }
  socket.write(Buffer.from('OKAY'))
  await readFrame()
  await delay(handshakeDelayMs)
  if (socket.destroyed) {
    return
  }
  socket.write(Buffer.from('OKAY'))
  // Now HTTP flows: read the request, write the response.
  let http = Buffer.alloc(0)
  for (;;) {
    http = Buffer.concat([http, await awaitChunk()])
    const headerEnd = http.indexOf('\r\n\r\n')
    if (headerEnd < 0) {
      continue
    }
    const head = http.subarray(0, headerEnd).toString('latin1')
    const match = /^content-length:\s*(\d+)/im.exec(head)
    const needed = (match ? Number(match[1]) : 0) + headerEnd + 4
    if (http.length < needed) {
      continue
    }
    break
  }
  const headerEnd = http.indexOf('\r\n\r\n')
  const head = http.subarray(0, headerEnd).toString('latin1')
  const [requestLine = ''] = head.split('\r\n')
  if (requestLine.startsWith('GET /ping')) {
    await delay(api.pingDelayMs)
    if (socket.destroyed) {
      return
    }
    writeHttp(socket, 200, 'pong')
    return
  }
  const bodyStart = headerEnd + 4
  const bodyLength = Number(/^content-length:\s*(\d+)/im.exec(head)?.[1] ?? '0')
  const body = http.subarray(bodyStart, bodyStart + bodyLength).toString('utf8')
  const parsed = JSON.parse(body) as {method?: string}
  const method = String(parsed.method ?? '')
  api.rpcRequests.push(method)
  const script = scripts[method]
  if (!script) {
    writeHttp(socket, 500, `unscripted ${method}`)
    return
  }
  if (script.kind === 'hang') {
    return
  }
  if (script.kind === 'rpc') {
    await delay(script.responseDelayMs)
    if (socket.destroyed) {
      return
    }
    writeHttp(
      socket,
      200,
      JSON.stringify({jsonrpc: '2.0', id: 1, result: script.result}),
    )
    return
  }
  if (script.kind === 'http') {
    writeHttp(socket, script.status, script.body)
    return
  }
  // trickle: promise a 10 000-byte body, then feed one byte every 200 ms forever.
  const length = 10_000
  socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${length}\r\n\r\n`)
  socket.write(Buffer.from('a'))
  const timer = setInterval(() => {
    if (socket.destroyed) {
      clearInterval(timer)
      timers.delete(timer)
      return
    }
    socket.write(Buffer.from('a'))
  }, 200)
  timers.add(timer)
}

function writeHttp(socket: net.Socket, status: number, body: string): void {
  const buf = Buffer.from(body)
  socket.write(`HTTP/1.1 ${status} OK\r\nContent-Length: ${buf.length}\r\n\r\n`)
  socket.write(buf)
}
