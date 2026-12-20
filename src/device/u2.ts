// A client for the uiautomator2 on-device server (u2.jar 0.4.1): the jar push, the app_process launch and
// readiness wait, JSON-RPC over HTTP through the adb server, and the restart when the server stops
// answering.

import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {packageNodes} from '../gboard/hierarchy.ts'
import {touchActions} from '../probe.ts'
import {
  adb,
  AdbConnection,
  AdbError,
  ConnectionLost,
  deviceShell,
  shellQuote,
  throwIfStrictLoss,
} from './adb.ts'
import {packagedJar} from './u2-jar.ts'
import {
  currentInspection,
  currentSignal,
  isInstance,
  pyRepr,
  runAbortable,
  sleep,
  throwIfAborted,
  tracked,
  writeArtifact,
} from './util.ts'

const DEVICE_JAR = '/data/local/tmp/u2.jar'
const SERVER_PORT = 9008
// The uiautomator2 client's default HTTP timeout for a JSON-RPC call.
const HTTP_TIMEOUT = 300
const SCROLL_STEPS = 55
const GBOARD = 'com.google.android.inputmethod.latin'
/** How long an event wait gives Gboard by default, from the tap, swipe or arm. */
const EVENT_WAIT_MS = 3000
/**
 * How long, after the deadline, an event wait gives one last `awaitEvents` to pick up what Gboard
 * recorded while the wait was running. A failure is swallowed, so the count may be low.
 */
export const EVENT_DRAIN_MS = 250
/** How many labels of Gboard's keys an event wait's timeout names. */
const TIMEOUT_LABELS = 80

export class HTTPError extends Error {
  override name = 'HTTPError'
}
export class RemoteDisconnected extends ConnectionLost {
  override name = 'RemoteDisconnected'
}
export class UiAutomationNotConnectedError extends Error {
  override name = 'UiAutomationNotConnectedError'
}
export class UiObjectNotFoundError extends Error {
  override name = 'UiObjectNotFoundError'
}
export class RPCError extends Error {
  override name = 'RPCError'
}
export class TapNotInjectedError extends Error {
  override name = 'TapNotInjectedError'
}
export class LaunchUiAutomationError extends Error {
  override name = 'LaunchUiAutomationError'
}

/**
 * Gboard did not reach the state an event wait expected within its bound. `events` is how many Gboard
 * accessibility events arrived in that time, and `lastEventMs` when the last one did, in milliseconds after
 * the tap, swipe or arm. No events after a tap or swipe mean it was probably lost.
 */
export class EventWaitTimeout extends Error {
  override name = 'EventWaitTimeout'
  readonly events: number
  readonly lastEventMs: number | undefined

  constructor(
    message: string,
    {
      events = 0,
      lastEventMs,
    }: {events?: number; lastEventMs?: number | undefined} = {},
  ) {
    super(message)
    this.events = events
    this.lastEventMs = lastEventMs
  }
}

/**
 * The uiautomator2 server restarted during an event wait, which drops the events it recorded. The tap or
 * swipe may have landed, so the wait does not repeat it.
 */
export class EventWatchLost extends Error {
  override name = 'EventWatchLost'
}

/** One Gboard accessibility event, its times in the device's uptime milliseconds. */
export type GboardEvent = {
  /** Its number since `armEvents`, from 1. */
  seq: number
  /** The event type, such as `TYPE_WINDOW_CONTENT_CHANGED`. */
  type: string
  /** When Gboard raised it. */
  eventTime: number
  /** When the server received it. */
  received: number
}

/** What an event wait returns: the dump that showed the expected state, what `until` read from it, and the events. */
export type EventWait<T> = {xml: string; value: T; events: GboardEvent[]}

/** Reads the expected state from a dump, `undefined` while the dump does not show it. */
export type Until<T> = (xml: string) => T | undefined

export type EventWaitOptions = {
  /** How long Gboard gets to show the state, in milliseconds from the tap, swipe or arm. */
  timeoutMs?: number
}

export type Swipe = {
  from: [number, number]
  to: [number, number]
  /** In seconds. */
  duration: number
}

export type AppInfo = {package: string; activity: string; pid: number}
export type Bounds = {left: number; top: number; right: number; bottom: number}
export type ObjInfo = {
  bounds?: Bounds
  visibleBounds?: Bounds
  selected?: boolean
  text?: string | null
  [key: string]: unknown
}

// UiSelector fields and their mask bits, as the server reads them.
const SELECTOR_FIELDS = {
  text: 0x01,
  textContains: 0x02,
  textMatches: 0x04,
  textStartsWith: 0x08,
  className: 0x10,
  classNameMatches: 0x20,
  description: 0x40,
  descriptionContains: 0x80,
  descriptionMatches: 0x0100,
  descriptionStartsWith: 0x0200,
  checkable: 0x0400,
  checked: 0x0800,
  clickable: 0x1000,
  longClickable: 0x2000,
  scrollable: 0x4000,
  enabled: 0x8000,
  focusable: 0x010000,
  focused: 0x020000,
  selected: 0x040000,
  packageName: 0x080000,
  packageNameMatches: 0x100000,
  resourceId: 0x200000,
  resourceIdMatches: 0x400000,
  index: 0x800000,
  instance: 0x01000000,
} as const

export type SelectorFields = Partial<
  Record<keyof typeof SELECTOR_FIELDS, string | number | boolean>
>

export class Device {
  waitTimeout = 20
  // The server this Device launched, if any. Its shell connection closes when the process exits, which
  // ends the server.
  #server: ServerProcess | undefined
  #closed = new AbortController()

  private constructor() {}

  /**
   * Start the server unless one already answers. When the start fails or the attempt aborts, a server the
   * start already launched is stopped before the error propagates.
   */
  static async connect(): Promise<Device> {
    const device = new Device()
    try {
      await device.startServer()
      throwIfAborted()
    } catch (error) {
      device.#server?.kill()
      device.#server = undefined
      throw error
    }
    return device
  }

  async startServer(): Promise<void> {
    await tracked('uiautomator2 start', async () => {
      await setupJar()
      throwIfAborted()
      if (this.#server?.exited) {
        this.#server = undefined
      }
      if (await checkAlive()) {
        return
      }
      throwIfAborted()
      const closed = this.#closed.signal
      const attempt = currentSignal()
      const connection = await runAbortable(
        attempt ? AbortSignal.any([attempt, closed]) : closed,
        () =>
          AdbConnection.service(
            `shell:CLASSPATH=${DEVICE_JAR} app_process / com.wetest.uia2.Main -p ${SERVER_PORT}`,
            600,
          ),
      )
      if (closed.aborted) {
        connection.close()
        closed.throwIfAborted()
      }
      const server = new ServerProcess(connection)
      this.#server = server
      throwIfAborted()
      const deadline = Date.now() + 30_000
      while (Date.now() < deadline) {
        if (server.output.includes('already registered')) {
          throw new LaunchUiAutomationError(
            `accessibility service already registered: ${server.output}`,
          )
        }
        if (server.exited) {
          throw new LaunchUiAutomationError(
            `server quit unexpectedly: ${server.output}`,
          )
        }
        if (await checkAlive()) {
          return
        }
        await sleep(0.5)
      }
      throw new LaunchUiAutomationError(`server not ready: ${server.output}`)
    })
  }

  /** Stop the server this Device launched. A server it found running is left alone. */
  async close(): Promise<void> {
    this.#closed.abort(new Error('Device is closed'))
    if (this.#server) {
      await this.stopServer()
    }
  }

  async stopServer(): Promise<void> {
    this.#server?.kill()
    this.#server = undefined
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      if (!(await checkAlive())) {
        return
      }
      await sleep(0.5)
    }
  }

  /**
   * One JSON-RPC call. A dead server is restarted once and the call repeated. Positional arguments go as a
   * list and a call without any as an empty object. Calls that depend on an armed event token disable restart.
   */
  rpc(
    method: string,
    params: unknown[] | Record<string, never> = {},
    timeout = HTTP_TIMEOUT,
    restart = true,
  ): Promise<unknown> {
    return tracked(`uiautomator2 ${method}`, async () => {
      try {
        return await jsonrpcOnce(method, params, timeout)
      } catch (error) {
        if (!restart || this.#closed.signal.aborted) {
          throw error
        }
        await this.#restartAfter(error)
        return await jsonrpcOnce(method, params, timeout)
      }
    })
  }

  /** Restart the server after a call failed because it died. Any other error is thrown again. */
  async #restartAfter(error: unknown): Promise<void> {
    if (
      !(
        isInstance(error, HTTPError) ||
        isInstance(error, UiAutomationNotConnectedError)
      )
    ) {
      throw error
    }
    throwIfAborted()
    throwIfStrictLoss(error)
    await this.stopServer()
    await this.startServer()
    throwIfAborted()
  }

  info(): Promise<Record<string, unknown>> {
    return this.rpc('deviceInfo', {}, 10) as Promise<Record<string, unknown>>
  }

  async dumpHierarchy(restart = true): Promise<string> {
    // The server sometimes returns an empty dump. Ask three times, a second apart, then return an empty
    // hierarchy.
    for (let attempt = 0; attempt < 3; attempt++) {
      const content = String(
        (await this.rpc(
          'dumpWindowHierarchy',
          [false, 50],
          HTTP_TIMEOUT,
          restart,
        )) ?? '',
      )
      if (content !== '' && !content.includes('<hierarchy rotation="0" />')) {
        return content
      }
      if (attempt < 2) {
        await sleep(1)
      }
    }
    return `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\r\n<hierarchy rotation="0" />`
  }

  async probeDrag(
    from: [number, number],
    to: [number, number],
    holdMs: number,
  ) {
    let point = from
    let pressed = false
    const inject = async (action: number) => {
      if (
        (await this.rpc(
          'injectInputEvent',
          [action, ...point, 0],
          HTTP_TIMEOUT,
          false,
        )) === false
      )
        throw new TapNotInjectedError(`rejected action ${action} at ${point}`)
    }
    try {
      for (const action of touchActions(from, to, holdMs)) {
        switch (action.type) {
          case 'pointerDown':
            pressed = true
            await inject(0)
            break
          case 'pause':
            await sleep(action.duration / 1000)
            break
          case 'pointerMove': {
            if (!pressed) break
            const start = Date.now()
            for (let index = 1; index <= 14; index++) {
              await sleep(
                Math.max(
                  0,
                  start + (action.duration * index) / 14 - Date.now(),
                ) / 1000,
              )
              point = [
                from[0] + ((action.x - from[0]) * index) / 14,
                from[1] + ((action.y - from[1]) * index) / 14,
              ]
              await inject(2)
            }
            break
          }
          case 'pointerUp':
            pressed = false
            await inject(1)
            break
        }
      }
    } finally {
      if (pressed) await inject(1)
    }
  }

  /**
   * Tap at `x`, `y`. The server answers whether the system accepted the injected release, which says
   * nothing about whether the app under it handled the tap. A rejected injection throws.
   */
  async click(x: number, y: number): Promise<void> {
    if ((await this.rpc('click', [x, y])) === false) {
      throw new TapNotInjectedError(`tap at ${x},${y} was not injected`)
    }
  }

  /**
   * Tap at `x`, `y` once. Unlike `click`, a server that dies during the call is not restarted to repeat it,
   * so a tap that may already have landed fails instead of landing twice. A rejected injection throws.
   */
  async clickOnce(x: number, y: number): Promise<void> {
    if ((await this.rpc('click', [x, y], HTTP_TIMEOUT, false)) === false) {
      throw new TapNotInjectedError(`tap at ${x},${y} was not injected`)
    }
  }

  /**
   * Press `x`, `y` and hold it `milliseconds` before the server lifts the finger, once. As with `clickOnce`, a
   * server that dies during the call is not restarted to repeat it, so a press that may already have landed
   * fails instead of landing twice. A rejected injection throws.
   */
  async holdOnce(x: number, y: number, milliseconds: number): Promise<void> {
    if (
      (await this.rpc('click', [x, y, milliseconds], HTTP_TIMEOUT, false)) ===
      false
    ) {
      throw new TapNotInjectedError(
        `press at ${x},${y} held ${milliseconds} ms was not injected`,
      )
    }
  }

  /** Swipe over `duration` seconds. uiautomator moves one step about every 5ms. */
  async swipe(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    duration: number,
  ): Promise<void> {
    await this.rpc('swipe', [fromX, fromY, toX, toY, swipeSteps(duration)])
  }

  /**
   * Save a screenshot as `<base>.jpg`, the JPEG at quality 80 the server returns. When the server has no
   * screenshot, fall back to screencap and `<base>.png`.
   */
  async screenshot(base: string): Promise<void> {
    const data = await this.rpc('takeScreenshot', [1, 80])
    throwIfAborted()
    if (typeof data === 'string' && data) {
      writeArtifact(`${base}.jpg`, Buffer.from(data, 'base64'))
      return
    }
    const png = await tracked('screencap', () =>
      AdbConnection.service('exec:screencap -p', 60),
    )
    try {
      writeArtifact(`${base}.png`, await png.readUntil(() => false))
    } finally {
      png.close()
    }
  }

  /** Screen size in pixels from `wm size`, swapped when the display is rotated. */
  async windowSize(): Promise<[number, number]> {
    const output = await deviceShell('wm size')
    const match =
      /Override size: (\d+)x(\d+)/.exec(output) ??
      /Physical size: (\d+)x(\d+)/.exec(output)
    if (!match) {
      throw new AdbError(`wm size output unexpected: ${output}`)
    }
    const width = Number(match[1])
    const height = Number(match[2])
    let rotation: number | undefined
    for (const line of (await deviceShell('dumpsys display')).split('\n')) {
      const orientation = /.*?orientation=(\d+)/.exec(line)
      if (orientation) {
        rotation = Number(orientation[1])
        break
      }
    }
    if (rotation === undefined) {
      throw new AdbError('rotation get failed')
    }
    return rotation % 2 === 1 ? [height, width] : [width, height]
  }

  /** The focused app from the window, activity or top dump, three attempts half a second apart. */
  async appCurrent(): Promise<AppInfo> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#appCurrentOnce()
      } catch (error) {
        if (!isInstance(error, AdbError) || attempt >= 3) {
          throw error
        }
        throwIfStrictLoss(error)
        await sleep(0.5 + Math.random() * 0.1)
      }
    }
  }

  async #appCurrentOnce(): Promise<AppInfo> {
    const focused = /mCurrentFocus=Window\{.*\s+([^\s]+)\/([^\s]+)\}/.exec(
      await deviceShell('dumpsys window windows'),
    )
    if (focused) {
      return {package: focused[1]!, activity: focused[2]!, pid: 0}
    }
    const resumed =
      /mResumedActivity: ActivityRecord\{.*?\s+([^\s]+)\/([^\s]+)\s.*?\}/.exec(
        await deviceShell('dumpsys activity activities'),
      )
    const resumedPackage = resumed?.[1]
    let last: AppInfo | undefined
    for (const activity of (await deviceShell('dumpsys activity top')).matchAll(
      /ACTIVITY ([^\s]+)\/([^/\s]+) \w+ pid=(\d+)/g,
    )) {
      last = {
        package: activity[1]!,
        activity: activity[2]!,
        pid: Number(activity[3]),
      }
      if (last.package === resumedPackage) {
        return last
      }
    }
    if (last) {
      return last
    }
    throw new AdbError("Couldn't get focused app")
  }

  /**
   * Start recording `pkg`'s accessibility events on the server, dropping those recorded so far. The
   * token is for `awaitEvents`, and the next `armEvents` or a server restart replaces it.
   */
  async armEvents(pkg: string): Promise<number> {
    return Number(await this.rpc('armEvents', [pkg]))
  }

  /**
   * Wait up to `timeoutMs` for events after `afterSeq`: `seq` is the newest event's number and `events`
   * every event after `afterSeq`, empty when none arrived in time. A token from before a restart throws.
   */
  async awaitEvents(
    token: number,
    afterSeq: number,
    timeoutMs: number,
  ): Promise<{seq: number; events: GboardEvent[]}> {
    const [seq, events] = (await this.rpc(
      'awaitEvents',
      [token, afterSeq, Math.max(0, Math.trunc(timeoutMs))],
      HTTP_TIMEOUT + timeoutMs / 1000,
    )) as [number, Array<[number, string, number, number]>]
    return {
      seq,
      events: events.map(([seq, type, eventTime, received]) => ({
        seq,
        type,
        eventTime,
        received,
      })),
    }
  }

  /**
   * Tap at `point`, then dump the hierarchy until `until` reads the expected state from it: once right
   * after the tap, and again after each batch of Gboard accessibility events. Events count from just
   * before the tap, so none is missed. Throws `EventWaitTimeout` when Gboard shows no such state within
   * `timeoutMs` of the tap, and `EventWatchLost` when the server restarted, without tapping again.
   */
  afterTap<T>(
    label: string,
    [x, y]: [number, number],
    until: Until<T>,
    options: EventWaitOptions = {},
  ): Promise<EventWait<T>> {
    return this.#eventWait(
      label,
      {name: 'tap', method: 'click', params: [x, y]},
      until,
      options,
    )
  }

  /** `afterTap` for a swipe, from `swipe.from` to `swipe.to` over `swipe.duration` seconds. */
  afterSwipe<T>(
    label: string,
    {from, to, duration}: Swipe,
    until: Until<T>,
    options: EventWaitOptions = {},
  ): Promise<EventWait<T>> {
    return this.#eventWait(
      label,
      {
        name: 'swipe',
        method: 'swipe',
        params: [...from, ...to, swipeSteps(duration)],
      },
      until,
      options,
    )
  }

  /** `afterTap` without an action, for a state Gboard reaches by itself, such as a late candidate. */
  watch<T>(
    label: string,
    until: Until<T>,
    options: EventWaitOptions = {},
  ): Promise<EventWait<T>> {
    return this.#eventWait(label, undefined, until, options)
  }

  async #eventWait<T>(
    label: string,
    action: {name: string; method: string; params: number[]} | undefined,
    until: Until<T>,
    {timeoutMs = EVENT_WAIT_MS}: EventWaitOptions,
  ): Promise<EventWait<T>> {
    // The budget covers the arm and every transport call after it. One abort signal, chained to the
    // attempt's, fires at the absolute deadline. The adb transport destroys its socket on abort, so an
    // in-flight handshake, partial response or long poll ends inside the bound.
    const started = Date.now()
    const deadline = started + timeoutMs
    const deadlineSentinel = new EventWaitDeadlineReached()
    const parent = currentSignal()
    const controller = new AbortController()
    const onParentAbort = () => controller.abort(parent!.reason)
    if (parent?.aborted) {
      controller.abort(parent.reason)
    } else {
      parent?.addEventListener('abort', onParentAbort, {once: true})
    }
    const timer = setTimeout(() => {
      controller.abort(deadlineSentinel)
    }, timeoutMs)
    const events: GboardEvent[] = []
    // The smallest host time minus device uptime seen when the newest event arrived, which maps event
    // times onto the host's clock. A long poll that returns on an event makes it exact up to the
    // call's own latency, and a batch of events found waiting overstates it.
    let offset = Infinity
    // The last dump that completed, '' before the first one. Carried into the timeout so its labels
    // survive an event batch that arrives right after the deadline.
    let lastXml = ''
    // The token the arm returned, 0 while the arm has not completed, so the drain knows to skip.
    let token = 0
    let lastSeq = 0
    const isDeadlineHit = (error: unknown) =>
      error === deadlineSentinel ||
      (parent?.aborted !== true && controller.signal.aborted)
    const drainRing = async (): Promise<void> => {
      // After the deadline, one last `awaitEvents` with a server-side timeout of 0 under a 250 ms host
      // bound reads the events Gboard already recorded. A failed drain can leave the count low.
      if (token === 0) {
        return
      }
      const drainController = new AbortController()
      const drainTimer = setTimeout(
        () => drainController.abort(new EventWaitDeadlineReached()),
        EVENT_DRAIN_MS,
      )
      const onParentForDrain = () => drainController.abort(parent!.reason)
      if (parent?.aborted) {
        drainController.abort(parent.reason)
      } else {
        parent?.addEventListener('abort', onParentForDrain, {once: true})
      }
      try {
        await runAbortable(drainController.signal, async () => {
          const [seq, raw] = (await jsonrpcOnce(
            'awaitEvents',
            [token, lastSeq, 0],
            HTTP_TIMEOUT,
          )) as [number, Array<[number, string, number, number]>]
          const batch = raw.map(([seq, type, eventTime, received]) => ({
            seq,
            type,
            eventTime,
            received,
          }))
          if (batch.length > 0) {
            offset = Math.min(offset, Date.now() - batch.at(-1)!.received)
            events.push(...batch)
            lastSeq = seq
          }
        })
      } catch (error) {
        parent?.throwIfAborted()
        throwIfStrictLoss(error)
        // Drain failed; the count may be low.
      } finally {
        clearTimeout(drainTimer)
        parent?.removeEventListener('abort', onParentForDrain)
      }
    }
    const buildTimeout = (): EventWaitTimeout => {
      const last = events.at(-1)
      return timeout(label, action?.name, timeoutMs, lastXml, {
        events: events.length,
        lastEventMs:
          last === undefined
            ? undefined
            : Math.max(0, Math.round(last.received + offset - started)),
      })
    }
    const timedOutAfterDrain = async (): Promise<EventWaitTimeout> => {
      await drainRing()
      return buildTimeout()
    }
    const runStep = async <V>(
      step: Step,
      run: () => Promise<V>,
    ): Promise<V> => {
      try {
        return await run()
      } catch (error) {
        parent?.throwIfAborted()
        throwIfStrictLoss(error)
        if (isDeadlineHit(error) || Date.now() >= deadline) {
          throw step === 'arm' ? armTimeout() : await timedOutAfterDrain()
        }
        if (isTransportLoss(error)) {
          throw lost(label, action?.name, step)
        }
        throw error
      }
    }
    const armTimeout = () =>
      new EventWaitTimeout(
        `${label}: no event watch was armed within ${timeoutMs} ms`,
        {events: 0},
      )
    try {
      return await runAbortable(controller.signal, async () => {
        token = Number(
          await runStep('arm', () =>
            tracked('uiautomator2 armEvents', () =>
              jsonrpcOnce('armEvents', [GBOARD], HTTP_TIMEOUT),
            ),
          ),
        )
        if (Date.now() >= deadline) {
          throw armTimeout()
        }
        if (action) {
          const answer = await runStep('action', () =>
            tracked(`uiautomator2 ${action.method}`, () =>
              jsonrpcOnce(action.method, action.params, HTTP_TIMEOUT),
            ),
          )
          if (Date.now() >= deadline) {
            throw await timedOutAfterDrain()
          }
          if (action.method === 'click' && answer === false) {
            throw new TapNotInjectedError(
              `tap at ${action.params.join(',')} was not injected`,
            )
          }
        }
        for (;;) {
          if (Date.now() >= deadline) {
            throw await timedOutAfterDrain()
          }
          // Empty dumps can be retried within this watch. A server restart would invalidate its token.
          const xml = await runStep('dump', () => this.dumpHierarchy(false))
          lastXml = xml
          if (Date.now() >= deadline) {
            throw await timedOutAfterDrain()
          }
          const value = until(xml)
          if (value !== undefined) {
            return {xml, value, events}
          }
          // Gboard changes its tree only with an event, so the next dump waits for one.
          let batch: {seq: number; events: GboardEvent[]}
          do {
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
              throw await timedOutAfterDrain()
            }
            batch = await runStep('poll', () =>
              this.#awaitEventsBounded(token, lastSeq, remaining),
            )
            if (Date.now() >= deadline && batch.events.length === 0) {
              throw await timedOutAfterDrain()
            }
          } while (batch.events.length === 0)
          offset = Math.min(offset, Date.now() - batch.events.at(-1)!.received)
          events.push(...batch.events)
          lastSeq = batch.seq
        }
      })
    } finally {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    }
  }

  /**
   * One long poll. The server waits up to `remainingMs` for an event; the transport gets a loose cap, since
   * the deadline abort is what cuts it short.
   */
  async #awaitEventsBounded(
    token: number,
    afterSeq: number,
    remainingMs: number,
  ): Promise<{seq: number; events: GboardEvent[]}> {
    const timeoutMs = Math.max(0, Math.trunc(remainingMs))
    const [seq, events] = (await tracked('uiautomator2 awaitEvents', () =>
      jsonrpcOnce(
        'awaitEvents',
        [token, afterSeq, timeoutMs],
        HTTP_TIMEOUT + timeoutMs / 1000,
      ),
    )) as [number, Array<[number, string, number, number]>]
    return {
      seq,
      events: events.map(([seq, type, eventTime, received]) => ({
        seq,
        type,
        eventTime,
        received,
      })),
    }
  }

  find(fields: SelectorFields): UiObject {
    return new UiObject(this, selector(fields))
  }
}

export class UiObject {
  readonly device: Device
  readonly selector: Record<string, unknown>

  constructor(device: Device, selector: Record<string, unknown>) {
    this.device = device
    this.selector = selector
  }

  async exists(): Promise<boolean> {
    return Boolean(await this.device.rpc('exist', [this.selector]))
  }

  async wait(timeout = this.device.waitTimeout): Promise<boolean> {
    try {
      return Boolean(
        await this.device.rpc(
          'waitForExists',
          [this.selector, Math.trunc(timeout * 1000)],
          timeout + 10,
        ),
      )
    } catch (error) {
      // A wait that fails over HTTP falls back to a plain existence check.
      if (!isInstance(error, HTTPError)) {
        throw error
      }
      throwIfStrictLoss(error)
      return this.exists()
    }
  }

  async mustWait(timeout?: number): Promise<void> {
    if (!(await this.wait(timeout))) {
      throw new UiObjectNotFoundError(
        `-32002 ${JSON.stringify(this.selector)} wait`,
      )
    }
  }

  async info(): Promise<ObjInfo> {
    return (await this.device.rpc('objInfo', [this.selector])) as ObjInfo
  }

  async click(timeout?: number): Promise<void> {
    await this.mustWait(timeout)
    const info = await this.info()
    const bounds = info.visibleBounds ?? info.bounds
    if (!bounds) {
      throw new RPCError(`no bounds for ${JSON.stringify(this.selector)}`)
    }
    await this.device.click(
      bounds.left + (bounds.right - bounds.left) * 0.5,
      bounds.top + (bounds.bottom - bounds.top) * 0.5,
    )
  }

  async getText(timeout?: number): Promise<string | null> {
    await this.mustWait(timeout)
    return (await this.device.rpc('getText', [this.selector])) as string | null
  }

  async scrollForward(steps = SCROLL_STEPS): Promise<boolean> {
    return Boolean(
      await this.device.rpc('scrollForward', [this.selector, true, steps]),
    )
  }
}

/**
 * The abort reason the event wait's deadline fires, so the transport's socket destroy propagates as the
 * wait's own timeout rather than as a generic abort.
 */
class EventWaitDeadlineReached extends Error {
  override name = 'EventWaitDeadlineReached'
  constructor() {
    super('event wait deadline reached')
  }
}

/**
 * The `EventWatchLost` an event wait throws after a transport loss. The action, when there was one, was
 * sent only when the loss happened at or after it, so the tail about the action not being repeated appears
 * only then.
 */
function lost(
  label: string,
  action: string | undefined,
  step: Step,
): EventWatchLost {
  const actionSent = action !== undefined && step !== 'arm'
  return new EventWatchLost(
    `${label}: the uiautomator2 server restarted after the ${actionSent ? action : 'arm'}, so its Gboard events are lost.${actionSent ? ` The ${action} may have landed, so it is not repeated.` : ''}`,
  )
}

type Step = 'arm' | 'action' | 'dump' | 'poll'

function isTransportLoss(error: unknown): boolean {
  if (
    isInstance(error, HTTPError) ||
    isInstance(error, UiAutomationNotConnectedError) ||
    isInstance(error, ConnectionLost)
  ) {
    return true
  }
  if (isInstance(error, RPCError) && error.message.includes('is not armed')) {
    return true
  }
  return false
}

/** The timeout of an event wait, naming the labels of Gboard's keys in its last dump. */
function timeout(
  label: string,
  action: string | undefined,
  timeoutMs: number,
  xml: string,
  counts: {events: number; lastEventMs: number | undefined},
): EventWaitTimeout {
  let labels: string[] = []
  try {
    labels = packageNodes(xml, GBOARD).map((node) => node.label)
  } catch {
    // A dump the parser rejects names no labels.
  }
  const after = action ? ` of the ${action}` : ''
  const message =
    counts.events === 0 && action
      ? `${label}: no Gboard accessibility event within ${timeoutMs} ms${after}, so the ${action} was probably lost`
      : `${label}: Gboard did not reach the expected state within ${timeoutMs} ms${after} (${counts.events} Gboard events${counts.lastEventMs === undefined ? '' : `, last at +${counts.lastEventMs} ms`}), labels: ${pyRepr(labels.slice(0, TIMEOUT_LABELS))}`
  return new EventWaitTimeout(message, counts)
}

/** uiautomator's steps for a swipe of `duration` seconds, one about every 5ms. */
function swipeSteps(duration: number): number {
  return Math.max(2, Math.trunc(duration * 200))
}

function selector(fields: SelectorFields): Record<string, unknown> {
  let mask = 0
  for (const key of Object.keys(fields) as Array<
    keyof typeof SELECTOR_FIELDS
  >) {
    mask |= SELECTOR_FIELDS[key]
  }
  return {mask, childOrSibling: [], childOrSiblingSelector: [], ...fields}
}

// NanoHTTPD reads a body without a charset as US-ASCII, so every non-ASCII character goes out escaped.
// Raw UTF-8 would garble patterns like 日本語.
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u0080-￿]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** Index of the end of a complete HTTP response in `data`, or -1 while it is incomplete. */
function responseEnd(data: Buffer): number {
  const headerEnd = data.indexOf('\r\n\r\n')
  if (headerEnd < 0) {
    return -1
  }
  const head = data.subarray(0, headerEnd).toString('latin1')
  const bodyStart = headerEnd + 4
  const length = /^content-length:\s*(\d+)/im.exec(head)
  if (length) {
    return data.length >= bodyStart + Number(length[1])
      ? bodyStart + Number(length[1])
      : -1
  }
  if (/^transfer-encoding:\s*chunked/im.test(head)) {
    let at = bodyStart
    for (;;) {
      const lineEnd = data.indexOf('\r\n', at)
      if (lineEnd < 0) {
        return -1
      }
      const size = parseInt(data.subarray(at, lineEnd).toString('latin1'), 16)
      if (size === 0) {
        const end = data.indexOf('\r\n', lineEnd + 2)
        return end < 0 ? -1 : end + 2
      }
      at = lineEnd + 2 + size + 2
      if (at > data.length) {
        return -1
      }
    }
  }
  return -1
}

function parseResponse(raw: Buffer): {
  status: number
  reason: string
  body: Buffer
} {
  const headerEnd = raw.indexOf('\r\n\r\n')
  const head = raw.subarray(0, headerEnd).toString('latin1')
  const statusLine = /^HTTP\/\d\.\d (\d+) ?(.*)/.exec(head)
  if (!statusLine) {
    throw new HTTPError(
      `malformed HTTP response: ${JSON.stringify(head.slice(0, 80))}`,
    )
  }
  let body = raw.subarray(headerEnd + 4)
  if (/^transfer-encoding:\s*chunked/im.test(head)) {
    const parts: Buffer[] = []
    let at = 0
    for (;;) {
      const lineEnd = body.indexOf('\r\n', at)
      const size = parseInt(body.subarray(at, lineEnd).toString('latin1'), 16)
      if (!size) {
        break
      }
      parts.push(body.subarray(lineEnd + 2, lineEnd + 2 + size))
      at = lineEnd + 2 + size + 2
    }
    body = Buffer.concat(parts)
  } else {
    const length = /^content-length:\s*(\d+)/im.exec(head)
    if (length) {
      body = body.subarray(0, Number(length[1]))
    }
  }
  return {status: Number(statusLine[1]), reason: statusLine[2] ?? '', body}
}

/** One HTTP request to the on-device server through the adb server, on a fresh connection. */
async function httpRequest(
  method: string,
  path: string,
  data: unknown,
  timeout: number,
): Promise<Buffer> {
  let connection: AdbConnection
  try {
    connection = await AdbConnection.service(`tcp:${SERVER_PORT}`, timeout)
  } catch (error) {
    if (isInstance(error, AdbError)) {
      throw new HTTPError(
        `Unable to connect to uiautomator2 server: ${currentInspection().message(error)}`,
        {cause: error},
      )
    }
    throw error
  }
  try {
    const body = data === undefined ? '' : asciiJson(data)
    const headers = [
      `${method} ${path} HTTP/1.1`,
      `Host: localhost:${SERVER_PORT}`,
      'User-Agent: uiautomator2',
      'Accept-Encoding: ',
      'Content-Type: application/json',
    ]
    if (body) {
      headers.push(`Content-Length: ${Buffer.byteLength(body)}`)
    }
    throwIfAborted()
    connection.socket.write(`${headers.join('\r\n')}\r\n\r\n${body}`)
    const raw = await connection.readUntil((buffer) => responseEnd(buffer) >= 0)
    let end = responseEnd(raw)
    if (end < 0) {
      if (raw.length === 0) {
        throw new RemoteDisconnected(
          'Remote end closed connection without response',
        )
      }
      const headerEnd = raw.indexOf('\r\n\r\n')
      const head = raw.subarray(0, Math.max(headerEnd, 0)).toString('latin1')
      // A response without a length or chunking ends when the server closes the connection.
      if (
        headerEnd < 0 ||
        /^(content-length|transfer-encoding):/im.test(head)
      ) {
        throw new RemoteDisconnected('connection closed mid-response')
      }
      end = raw.length
    }
    const response = parseResponse(raw.subarray(0, end))
    if (response.status !== 200) {
      throw new HTTPError(
        `HTTP request failed: ${response.status} ${response.reason}`,
      )
    }
    return response.body
  } finally {
    connection.close()
  }
}

async function jsonrpcOnce(
  method: string,
  params: unknown,
  timeout: number,
): Promise<unknown> {
  const payload = {jsonrpc: '2.0', id: 1, method, params}
  const text = (
    await httpRequest('POST', '/jsonrpc/0', payload, timeout)
  ).toString('utf8')
  const data: unknown = JSON.parse(text)
  if (typeof data !== 'object' || data === null) {
    throw new RPCError('Unknown RPC error: not a dict')
  }
  if ('error' in data) {
    const error = (data.error ?? {}) as {code?: unknown; message?: unknown}
    const message = String(error.message ?? '')
    if (text.includes('UiAutomation not connected')) {
      throw new UiAutomationNotConnectedError('UiAutomation not connected')
    }
    if (message.includes('android.os.DeadObjectException')) {
      throw new UiAutomationNotConnectedError('android.os.DeadObjectException')
    }
    if (message.includes('android.os.DeadSystemRuntimeException')) {
      throw new UiAutomationNotConnectedError(
        'android.os.DeadSystemRuntimeException',
      )
    }
    if (message.includes('uiautomator.UiObjectNotFoundException')) {
      throw new UiObjectNotFoundError(`${String(error.code)} ${message}`)
    }
    throw new RPCError(`Unknown RPC error: ${String(error.code)} ${message}`)
  }
  if (!('result' in data)) {
    throw new RPCError('Unknown RPC error: no result field')
  }
  return data.result
}

class ServerProcess {
  readonly connection: AdbConnection
  output = ''

  constructor(connection: AdbConnection) {
    this.connection = connection
    // The server lives as long as this shell. Do not let it hold the Node process open.
    connection.socket.unref()
    connection.socket.setTimeout(0)
    connection.stream((chunk) => {
      this.output += chunk.toString('utf8')
    })
  }

  get exited(): boolean {
    return this.connection.closed
  }

  kill(): void {
    this.connection.close()
  }
}

async function checkAlive(): Promise<boolean> {
  try {
    return (
      (await httpRequest('GET', '/ping', undefined, 10)).toString() === 'pong'
    )
  } catch (error) {
    if (isInstance(error, HTTPError) || isInstance(error, ConnectionLost)) {
      throwIfStrictLoss(error)
      return false
    }
    throw error
  }
}

async function setupJar(): Promise<void> {
  const local = packagedJar()
  const md5 = createHash('md5').update(readFileSync(local)).digest('hex')
  let output = await deviceShell(shellQuote(['toybox', 'md5sum', DEVICE_JAR]))
  throwIfAborted()
  if (output.includes('toybox') && output.includes('not found')) {
    output = await deviceShell(shellQuote(['md5', DEVICE_JAR]))
  }
  throwIfAborted()
  if (!output.includes(md5)) {
    await adb(['push', local, DEVICE_JAR], 120)
  }
}
