// Scratch first-tap diagnostics for the iOS ladder's rung 3, not for merge.
//
// The question is what swallows the first tap on the field in a fresh simulator's first session: the run
// clicks the field over WebDriver, falls back to a native click on the web view's text view, and in 2 of 7
// runs on main neither brought the keyboard up. Nothing here runs unless `THUMBJAR_IOS_DIAG` is `1`, so a
// run without it takes the same path, the same commands and the same waits as before.
//
// With it on, one `runOnSimulator` call writes, into the run's out directory:
//
// - `timeline.jsonl`, one line per moment the driver can name, in milliseconds since the epoch on this
//   host's clock: the session opening, Safari as Appium first sees it, the URL going out, the page's load,
//   each tap leaving and coming back, and the page's recorded events after each tap. The clock is the one
//   `log show --style ndjson` timestamps are on, so a line here converts to a line there.
// - `focus-trace.jsonl`, one line per checkpoint: what the page says about itself, what Appium says the
//   active app is, which of the usual covers the native hierarchy holds, the web view's text view rect,
//   the point the native arms tap at the centre of it, and every tap sent so far.
// - `trace-<call>-<checkpoint>.xml` and `.png`, the native hierarchy and the screen at that checkpoint.
//
// The page's own events carry `performance.timeOrigin` and `event.timeStamp`, so each converts to the host
// clock as `timeOrigin + timeStamp` without trusting the page's `Date.now()`.
//
// Run 2 found a second failure the trace above cannot tell apart from a pass that was slow: the page got
// the whole tap, `pointerdown` and `touchstart` then `pointerup` and `touchend`, with no cancel and no
// focus after it. So a checkpoint also reads the things that would make a whole tap land on nothing:
// whether the page has the focus and is visible, where the field is and how the visual viewport sits over
// it, and what the page finds at the very point the arm taps. The taps around it are bracketed, one
// checkpoint just before the first tap and one after it settles, so a reading that changed across the tap
// can be told from one that was already that way.

import {appendFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import type {remote} from 'webdriverio'
import {type ScreenRect, screenRect, tapPoint} from './first-tap.ts'

type Browser = Awaited<ReturnType<typeof remote>>

/** The environment variable that turns the trace on. Anything but `1` leaves every call below a no-op. */
const DIAGNOSE_ENV = 'THUMBJAR_IOS_DIAG'

/** Whether this process was asked for the trace. Read per call, so a test can set it around one run. */
function diagnosing(): boolean {
  return process.env[DIAGNOSE_ENV] === '1'
}

/** One tap the driver sent, bounded by the epoch times the request left and WebDriverAgent answered it. */
type TapRecord = {
  /** Which tap it is: `web` for the click on the page's field, `native-textview` for the fallback. */
  tap: string
  startedAt: number
  finishedAt?: number
  ms?: number
  ok?: boolean
  error?: string
}

/**
 * The trace of one `runOnSimulator` call. Every method is a no-op while {@link diagnosing} is false, and
 * `tap` then only awaits the click it was given.
 */
type Diagnostics = {
  /** Whether this call is being traced, for the waits and pauses only the trace makes. */
  readonly on: boolean
  /** The session the later reads go through, once `remote` has returned one. */
  attach(browser: Browser): void
  /** One `timeline.jsonl` line. */
  mark(kind: string, fields?: Record<string, unknown>): void
  /**
   * A mark whose time later ones measure themselves against, such as the page's load, which the first tap
   * reports its distance from.
   */
  stamp(kind: string, fields?: Record<string, unknown>): void
  /** How long ago each {@link stamp} was, for a mark that says when in the session it happened. */
  since(): {sinceMs: Record<string, number>}
  /**
   * Install the page's event listeners, which record the whole cancel signature. Safe to call again: the
   * window's listeners go on once, and the field's each time the page mounts a new one.
   */
  installPageTrace(): Promise<void>
  /** Mark the page's recorded events so far, naming what they are being read after. */
  markPageEvents(after: string): Promise<void>
  /** One `focus-trace.jsonl` row, with the native hierarchy and the screen beside it. */
  checkpoint(name: string): Promise<void>
  /** Send a tap named `tap` and record what WebDriverAgent answered it with. */
  tap<Result>(tap: string, click: () => Promise<Result>): Promise<Result>
}

/**
 * The page's listeners. `pointercancel` and `touchcancel` are the point of it: earlier probes saw
 * `pointerdown` and `touchstart` arrive and then the touch taken away, with no `focus` after it.
 *
 * Run 2's second failure has none of those: the page got the whole tap and the field stayed unfocused. So
 * each record also carries what the page was at that moment, `document.hasFocus()` and
 * `document.visibilityState`, and `visibilitychange` on the document and the window's own `focus` and
 * `blur` are recorded beside the touch. `focus` and `blur` do not bubble but a capture listener on the
 * window sees both the window's own and an element's, so `target` names which: `#window` for the window,
 * `#document` for the document, and the tag and id for an element.
 */
const PAGE_TRACE = `
const types = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'click', 'focus', 'focusin', 'blur', 'focusout']
window.__thumbjarDiagTrace = window.__thumbjarDiagTrace ?? []
const named = (target) => {
  if (target === window) {
    return {tag: '#window', id: ''}
  }
  if (target === document) {
    return {tag: '#document', id: ''}
  }
  return {tag: target && target.tagName, id: target && target.id}
}
const record = (type, listener, event) => {
  window.__thumbjarDiagTrace.push({
    type,
    listener,
    time: Date.now(),
    timestamp: event.timeStamp,
    timeOrigin: performance.timeOrigin,
    target: named(event.target),
    hasFocus: document.hasFocus(),
    visibilityState: document.visibilityState,
    isTrusted: event.isTrusted,
    eventPhase: event.eventPhase,
    defaultPrevented: event.defaultPrevented,
    x: event.clientX ?? (event.changedTouches && event.changedTouches[0] ? event.changedTouches[0].clientX : null),
    y: event.clientY ?? (event.changedTouches && event.changedTouches[0] ? event.changedTouches[0].clientY : null),
  })
}
const listen = (target, listener) => {
  for (const type of types) {
    target.addEventListener(type, (event) => record(type, listener, event), {capture: true, passive: true})
  }
}
if (window.__thumbjarDiagWindow !== true) {
  window.__thumbjarDiagWindow = true
  listen(window, 'window')
  document.addEventListener('visibilitychange', (event) => record('visibilitychange', 'document', event), {capture: true, passive: true})
}
const field = window.__thumbjar === undefined ? null : window.__thumbjar.field()
if (field !== null && window.__thumbjarDiagField !== field) {
  window.__thumbjarDiagField = field
  listen(field, 'field')
}
return JSON.stringify({window: true, field: field !== null, events: window.__thumbjarDiagTrace.length})`

/** The page's events so far, as the page recorded them. */
const PAGE_EVENTS = 'return JSON.stringify(window.__thumbjarDiagTrace ?? [])'

/**
 * What the page says about itself at a checkpoint. `fieldFocused` is the question the whole probe is
 * about: whether the tap left the field with the focus, read the same way the driver's boundary reads it.
 *
 * `arguments[0]` is the screen the tap is aimed at: `point`, the point in device points the native arms
 * send the touch to, and `rect`, the native text view's rect in those same points, both as WebDriverAgent
 * reports them. `elementAtTapPoint` is what the page finds at that point, which says whether anything in
 * the page is on top of the field where the touch lands.
 *
 * The two coordinate systems are tied together by that rect and the field's own `getBoundingClientRect`:
 * the native text view on this page is the field, so its rect in points is the field's rect in CSS pixels.
 * `scale` is one against the other and `tapPointCss` is `point` through it. Anchoring on the field means a
 * point at the centre of the rect the arm read comes out at the centre of the field, so this does not say
 * whether the arm aimed at the field: it says what the page has at the point the arm aimed at, and whether
 * the rect moved between the arm reading it and this checkpoint, which shows up as a `tapPointCss` away
 * from the field's centre.
 */
const PAGE_CHECKPOINT = `
const aim = arguments[0]
const field = window.__thumbjar === undefined ? null : window.__thumbjar.field()
const active = document.activeElement
const viewport = window.visualViewport ?? null
const fieldRect = field === null ? null : field.getBoundingClientRect()
const name = (node) => node === null || node === undefined ? null : {tag: node.tagName, id: node.id}
let tapPointCss = null
let atTapPoint = null
if (aim && aim.point && aim.rect && fieldRect !== null && aim.rect.width > 0 && aim.rect.height > 0) {
  const scale = aim.rect.width / fieldRect.width
  tapPointCss = {
    x: fieldRect.left + (aim.point.x - aim.rect.x) / scale,
    y: fieldRect.top + (aim.point.y - aim.rect.y) / scale,
    scale,
  }
  atTapPoint = document.elementFromPoint(tapPointCss.x, tapPointCss.y)
}
return JSON.stringify({
  readyState: document.readyState,
  visibilityState: document.visibilityState,
  hasFocus: document.hasFocus(),
  timeOrigin: performance.timeOrigin,
  now: Date.now(),
  activeElement: name(active),
  fieldFocused: field !== null && active !== null && field.contains(active),
  fieldRect: fieldRect === null ? null : {x: fieldRect.x, y: fieldRect.y, width: fieldRect.width, height: fieldRect.height, top: fieldRect.top, left: fieldRect.left},
  visualViewport: viewport === null ? null : {offsetTop: viewport.offsetTop, offsetLeft: viewport.offsetLeft, pageTop: viewport.pageTop, pageLeft: viewport.pageLeft, width: viewport.width, height: viewport.height, scale: viewport.scale},
  tapPoint: aim === null || aim === undefined ? null : aim.point,
  tapPointCss,
  elementAtTapPoint: name(atTapPoint),
  fieldAtTapPoint: field !== null && atTapPoint !== null && field.contains(atTapPoint),
  text: field === null ? null : field.textContent,
  events: window.__thumbjarDiagTrace ?? null,
})`

/**
 * What a checkpoint looks for in the native hierarchy, by the short name it is recorded under and the text
 * that is in the hierarchy when it is there. `Keyboard` is what the driver is waiting for; the rest are
 * covers, each a reason a tap would not reach the page underneath.
 */
const COVERS = [
  ['Keyboard', 'XCUIElementTypeKeyboard'],
  ['Alert', 'XCUIElementTypeAlert'],
  ['Sheet', 'XCUIElementTypeSheet'],
  ['TipView', 'TipView'],
  ['PopoverDismissRegion', 'PopoverDismissRegion'],
] as const

/**
 * The trace of the call whose artifacts are named `call`, writing into `out`. `web` and `native` are the
 * caller's own context switches, so a read here leaves the session where the driver expects it.
 */
export function iosDiagnostics(options: {
  out: string
  call: string
  web: () => Promise<void>
  native: () => Promise<void>
  textView: string
}): Diagnostics {
  const on = diagnosing()
  // One path segment, so a checkpoint's files sit beside the other diagnostics rather than under the
  // call's own directory, where a reader comparing legs would have to go looking for them.
  const call = options.call.replaceAll(/[/\\]/g, '-')
  const stamps = new Map<string, number>()
  const taps: TapRecord[] = []
  let browser: Browser | undefined

  function write(file: string, row: Record<string, unknown>) {
    appendFileSync(
      join(options.out, file),
      `${JSON.stringify({call, ...row})}\n`,
    )
  }
  function mark(kind: string, fields: Record<string, unknown> = {}) {
    if (!on) {
      return
    }
    write('timeline.jsonl', {
      kind,
      at: Date.now(),
      ...(browser === undefined ? {} : {sessionId: browser.sessionId}),
      ...fields,
    })
  }
  /** `read`'s answer, or the error it failed with, so one failed diagnostic keeps the rest of the row. */
  async function capture(read: () => Promise<unknown>): Promise<unknown> {
    try {
      return await read()
    } catch (error) {
      return {error: String(error)}
    }
  }
  /** A script's answer parsed, which every script above returns as a JSON string. */
  async function evaluate(
    script: string,
    ...args: unknown[]
  ): Promise<unknown> {
    await options.web()
    const serialized: unknown = await browser?.execute(script, ...args)
    return typeof serialized === 'string' ? JSON.parse(serialized) : serialized
  }
  /**
   * The screen the tap is aimed at, read from the native context: the text view's rect and the point
   * {@link tapPoint} sends the touch to, which the native arms tap and {@link PAGE_CHECKPOINT} converts
   * into the page's own coordinates. Read at each checkpoint rather than once, so a rect that moved
   * between the first tap and a later checkpoint is visible as a move rather than hidden by a stale read.
   */
  async function aim(): Promise<{
    rect: ScreenRect
    point: {x: number; y: number}
  } | null> {
    if (browser === undefined) {
      return null
    }
    try {
      await options.native()
      const rect = await screenRect(browser, options.textView)
      return {rect, point: tapPoint(rect)}
    } catch {
      // A rect the driver cannot read leaves the rest of the checkpoint: the page's own reading drops
      // the two fields it would have filled and keeps the others.
      return null
    }
  }
  return {
    on,
    attach(session) {
      browser = session
    },
    mark,
    stamp(kind, fields = {}) {
      stamps.set(kind, Date.now())
      mark(kind, fields)
    },
    since() {
      const now = Date.now()
      return {
        sinceMs: Object.fromEntries(
          [...stamps].map(([kind, at]) => [kind, now - at]),
        ),
      }
    },
    async installPageTrace() {
      if (!on) {
        return
      }
      mark('page-trace', {installed: await capture(() => evaluate(PAGE_TRACE))})
    },
    async markPageEvents(after) {
      if (!on) {
        return
      }
      mark('page-events', {
        after,
        events: await capture(() => evaluate(PAGE_EVENTS)),
      })
    },
    async checkpoint(name) {
      if (!on) {
        return
      }
      const row: Record<string, unknown> = {
        checkpoint: name,
        startedAt: Date.now(),
        taps: taps.map((tap) => ({...tap})),
      }
      try {
        // The page's reading takes the tap's point, so the rect is read first, in the native context the
        // checkpoint goes back to below anyway.
        const aimed = await aim()
        row.textViewRect = aimed?.rect
        row.tapPoint = aimed?.point
        row.page = await capture(() => evaluate(PAGE_CHECKPOINT, aimed))
        await options.native()
        row.activeAppInfo = await capture(() =>
          Promise.resolve(browser?.execute('mobile: activeAppInfo')),
        )
        row.source = await capture(async () => {
          const source = (await browser?.getPageSource()) ?? ''
          writeFileSync(join(options.out, `trace-${call}-${name}.xml`), source)
          return Object.fromEntries(
            COVERS.map(([name, text]) => [name, source.includes(text)]),
          )
        })
        row.screenshot = await capture(async () => {
          const path = join(options.out, `trace-${call}-${name}.png`)
          await browser?.saveScreenshot(path)
          return path
        })
      } finally {
        row.finishedAt = Date.now()
        write('focus-trace.jsonl', row)
      }
    },
    async tap(tap, click) {
      if (!on) {
        return await click()
      }
      const record: TapRecord = {tap, startedAt: Date.now()}
      taps.push(record)
      mark('tap-sent', {tap, startedAt: record.startedAt})
      try {
        const result = await click()
        record.ok = true
        return result
      } catch (error) {
        record.ok = false
        record.error = String(error)
        throw error
      } finally {
        record.finishedAt = Date.now()
        record.ms = record.finishedAt - record.startedAt
        mark('tap-returned', {...record})
      }
    },
  }
}
