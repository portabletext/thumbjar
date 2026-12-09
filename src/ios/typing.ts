import {appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {remote} from 'webdriverio'
import {PageExceptionError} from '../device/cdp.ts'
import {openedPageUrl} from '../device/page-url.ts'
import {pyRepr, recordArtifact, sleep, writeArtifact} from '../device/util.ts'
import {claimArtifactName, type DeviceTest} from '../driver.ts'
import {unsupportedReason} from '../gboard/support.ts'
import {
  FIELD_BOUNDARY,
  NOT_CONNECTED,
  failedStepRecords,
  graphemeSelection,
  withStepRecords,
  type StepTaps,
} from '../gboard/typing.ts'
import {
  graphemes,
  hasCharacter,
  invalidateKeyMap,
  KeyUnavailableError,
  READ_TAP_INPUT,
  type KeyMap,
  type TapInput,
} from '../key-map.ts'
import {composes} from '../keyboard.ts'
import {cannotDriveNote} from '../step-shape.ts'
import type {
  Json,
  PageEvent,
  ResolvedRunOptions,
  Run,
  StepRecord,
} from '../steps.ts'
import {SESSION_START_MS} from './budget.ts'
import {keyboardSettings, safariCapabilities} from './capabilities.ts'
import {dumpEvent, dumpSource} from './dump.ts'
import {focusField, readyField} from './field.ts'
import {
  iosKeyboard,
  iosSpaceTypes,
  selectIosLayout,
  typeIosText,
} from './key-map.ts'
import {enabledKeyboards, iosKeyMapDirectory, nativeKeyboard} from './keys.ts'

type PageState = {text: string | null; events: PageEvent[]; state?: unknown}

/** The page's serialized state, or `null` while it is not connected. */
const STATE =
  'return window.__thumbjar === undefined ? null : JSON.stringify(window.__thumbjar.state())'

/** How long a page step waits for its action, as on Android. */
const PAGE_ACTION_SECONDS = 10

/** How often a page step polls its action's outcome. */
const PAGE_ACTION_POLL_MS = 100

/** How long a read of the page waits for a page between `disconnect` and `connectJar`, as on Android. */
const CONNECTED_MS = 20_000

/** How often a read of the page checks whether it has connected again. */
const CONNECTED_POLL_MS = 1000

/** How long a compose step waits for the page to record its input. */
const COMMIT_MS = 5000

/** How often a compose step polls the page for its input. */
const COMMIT_POLL_MS = 100

/**
 * Starts `window.__thumbjar.action(arguments[0], arguments[1])`, or returns `null` while the page is not
 * connected, and keeps its outcome on `window` for
 * `PAGE_ACTION_OUTCOME` to poll, so the step depends neither on whether Safari's WebDriver awaits a
 * returned promise nor on an async callback. Each start replaces the outcome, so an earlier action that
 * settles late cannot settle a later step.
 *
 * A rejection is described as close to Chrome's DevTools description as Safari allows: an `Error`'s
 * stack, after its `String` when the stack does not start with it, as Safari's does not, else the thrown
 * value's `String`.
 */
const START_PAGE_ACTION = `
if (window.__thumbjar === undefined) return null
const outcome = {settled: false}
window.__thumbjarAction = outcome
new Promise((resolve) => resolve(window.__thumbjar.action(arguments[0], arguments[1]))).then(
  () => {
    outcome.settled = true
  },
  (error) => {
    try {
      const header = String(error)
      const stack = error instanceof Error ? error.stack : undefined
      outcome.error =
        typeof stack !== 'string' || stack === ''
          ? header
          : stack.startsWith(header)
            ? stack
            : header + '\\n' + stack
    } catch {
      outcome.error = 'no description'
    }
    outcome.settled = true
  },
)
return true`

/** The started action's outcome, `null` when the page no longer holds one. */
const PAGE_ACTION_OUTCOME =
  'return JSON.stringify(window.__thumbjarAction ?? null)'

type PageActionOutcome = {settled: boolean; error?: string} | null

/**
 * How long an enter or backspace step waits after its last tap before it records the page, whatever the
 * page did, as Android's `settle` in `src/gboard/typing.ts` waits 1.5 seconds after each step.
 */
const SETTLE_MS = 1500

/**
 * Scratch diagnosis probe for thumbjar#78, not for merge. Which session of this worker process is running,
 * so the summary can tell the leg's first session from the ones after it. The key map walk runs in the main
 * process, through `src/ios/keys.ts`, so session 1 here is the first session a test opens.
 */
let sessionCount = 0

/**
 * Scratch diagnosis probe, not for merge. The listeners `THUMBJAR_PROBE_FOCUS=1` installs in the page: the
 * whole cancel signature, each row carrying `event.timeStamp` and the page's `performance.timeOrigin`, so a
 * page event converts to this host's clock as timeOrigin + timeStamp and lines up with out/device.log.
 */
const INSTALL_FOCUS_TRACE = `
  // A navigation clears the page, so this may run more than once. It keeps the events it already has.
  window.__thumbjarFocusTrace = window.__thumbjarFocusTrace ?? []
  const types = ['pointerdown', 'pointercancel', 'pointerup', 'touchstart', 'touchend', 'touchcancel', 'mousedown', 'click', 'focus', 'focusin', 'blur']
  const listen = (target, listener) => {
    for (const type of types) target.addEventListener(type, (event) => {
      window.__thumbjarFocusTrace.push({
        type, listener, time: Date.now(), timestamp: event.timeStamp,
        timeOrigin: performance.timeOrigin,
        target: {tag: event.target?.tagName, id: event.target?.id},
        isTrusted: event.isTrusted, eventPhase: event.eventPhase,
        x: event.clientX ?? event.changedTouches?.[0]?.clientX ?? null,
        y: event.clientY ?? event.changedTouches?.[0]?.clientY ?? null,
      })
    }, {capture: true, passive: true})
  }
  // Only the first install listens on the window: a second one would record every event twice.
  if (!window.__thumbjarTracedWindow) {
    window.__thumbjarTracedWindow = true
    listen(window, 'window')
  }
  window.__thumbjarTraceField = () => {
    const field = window.__thumbjar ? window.__thumbjar.field() : null
    if (!field) return false
    if (window.__thumbjarTracedField !== field) listen(field, 'field')
    window.__thumbjarTracedField = field
    return true
  }
  window.__thumbjarTraceField()
`

/** The diagnosis dump's file-name form of a key name: `Return`, `space`, `a`, or `u3042` for a kana key. */
function dumpKeyTag(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9]/g, '')
  return (
    safe ||
    [...name]
      .map((character) => `u${character.codePointAt(0)!.toString(16)}`)
      .join('')
  )
}

/**
 * Drive `options` in Mobile Safari through Appium. `onPageException` hears a step's page exception as
 * soon as the step fails, before the failure's diagnostics and the session's cleanup, which a later abort
 * can interrupt. A `type` step's `text` is typed through `keyMap`, the map the global setup provides.
 */
export async function runOnSimulator(
  context: Pick<DeviceTest, 'signal' | 'task'>,
  options: ResolvedRunOptions,
  onTaps?: (taps: StepTaps[], records: StepRecord[]) => void,
  onPageException?: (error: PageExceptionError) => void,
  keyMap?: KeyMap,
): Promise<Run> {
  context.signal.throwIfAborted()
  const records: StepRecord[] = []
  let activeKeys: string[] | undefined
  const artifact = join(
    options.out,
    claimArtifactName(options.out, context.task, options.keyboard),
  )
  const result: Record<string, unknown> = {
    options,
    records,
  }
  let browser!: Awaited<ReturnType<typeof remote>>
  let webContext = ''

  // Scratch diagnosis probe for #78, not for merge. THUMBJAR_PROBE_FOCUS=1 turns on the first-tap focus
  // trace, ported from probe/ios-reliability (5a910b9). Everything it writes goes into the dump directory
  // THUMBJAR_DUMP names, next to the sources and events, so one run's artifacts read as one timeline, and
  // into `options.out` when only the trace is on.
  const trace = process.env.THUMBJAR_PROBE_FOCUS === '1'
  const sessionIndex = ++sessionCount
  // The run's own directory, so a warm run that dumps elsewhere does not append to the cold run's trace.
  const probeOut = process.env.THUMBJAR_DUMP || options.out
  const setupClicks: Array<Record<string, unknown>> = []
  const textViewSelector =
    '(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]'
  /**
   * One line of `out/timeline.jsonl`, in milliseconds since the epoch on this host's clock. The page's own
   * events carry `performance.timeOrigin` and `event.timeStamp`, so every row can be read on one clock and
   * lined up with `out/device.log`.
   */
  function mark(kind: string, fields: Record<string, unknown> = {}) {
    if (!trace) {
      return
    }
    appendFileSync(
      join(probeOut, 'timeline.jsonl'),
      `${JSON.stringify({sessionIndex, kind, at: Date.now(), ...fields})}\n`,
    )
  }
  /** The page's recorded events so far, each with its own `performance.timeOrigin` and `event.timeStamp`. */
  async function markPageEvents(after: string) {
    if (!trace) {
      return
    }
    try {
      await web()
      const events = await browser.execute(
        'return JSON.stringify(window.__thumbjarFocusTrace ?? [])',
      )
      mark('page-events', {
        after,
        events: typeof events === 'string' ? JSON.parse(events) : null,
      })
    } catch (error) {
      mark('page-events', {after, error: String(error)})
    }
  }
  /** One row of `out/focus-trace.jsonl`: what the page and the device showed at `checkpoint`. */
  async function checkpoint(checkpoint: string) {
    if (!trace) {
      return
    }
    const row: Record<string, unknown> = {
      sessionIndex,
      sessionId: browser.sessionId,
      checkpoint,
      startedAt: Date.now(),
      clicks: [...setupClicks],
    }
    // Keep partial evidence if an individual diagnostic command fails.
    async function capture(name: string, read: () => Promise<unknown>) {
      try {
        row[name] = await read()
      } catch (error) {
        row[name] = {error: String(error)}
      }
    }
    try {
      await capture('web', async () => {
        await web()
        return browser.execute(`return {
          readyState: document.readyState,
          visibilityState: document.visibilityState,
          hasFocus: document.hasFocus(),
          timeOrigin: performance.timeOrigin,
          activeElement: {tag: document.activeElement?.tagName, id: document.activeElement?.id},
          events: window.__thumbjarFocusTrace ?? null
        }`)
      })
      await native()
      await capture('activeAppInfo', () =>
        browser.execute('mobile: activeAppInfo'),
      )
      await capture('source', async () => {
        const source = await browser.getPageSource()
        writeArtifact(
          join(probeOut, `trace-${sessionIndex}-${checkpoint}.xml`),
          source,
        )
        return Object.fromEntries(
          ['Alert', 'Sheet', 'Keyboard', 'TipView', 'PopoverDismissRegion'].map(
            (type) => [type, source.includes(type)],
          ),
        )
      })
      await capture('textViewRect', async () => {
        const element = browser.$(textViewSelector)
        return {...(await element.getLocation()), ...(await element.getSize())}
      })
      await capture('screenshot', async () => {
        const path = join(probeOut, `trace-${sessionIndex}-${checkpoint}.png`)
        await browser.saveScreenshot(path)
        return path
      })
    } finally {
      row.finishedAt = Date.now()
      appendFileSync(
        join(probeOut, 'focus-trace.jsonl'),
        `${JSON.stringify(row)}\n`,
      )
    }
  }
  /**
   * Install the focus trace in the page and attach it to the field, idempotently. A probe must never fail
   * the session it is recording, so a failure here is recorded as a mark and swallowed: in run
   * 48264848761 leg 1 the trace's own `window.__thumbjarTraceField()` threw after a navigation had cleared
   * it, and that leg recorded nothing at all.
   */
  async function installFocusTrace(at: string) {
    if (!trace) {
      return
    }
    try {
      await web()
      await browser.execute(INSTALL_FOCUS_TRACE)
      mark('trace-installed', {
        at,
        field: await browser.execute(
          'return window.__thumbjarTraceField ? window.__thumbjarTraceField() : null',
        ),
      })
    } catch (error) {
      mark('trace-installed', {at, error: String(error)})
    }
  }
  /** A tap the probe sends, bounded by the epoch times the request left and its answer came back. */
  async function setupClick(kind: string, click: () => Promise<unknown>) {
    if (!trace) {
      await click()
      return
    }
    const entry: Record<string, unknown> = {kind, startedAt: Date.now()}
    setupClicks.push(entry)
    mark('tap-sent', {kind, startedAt: entry.startedAt})
    try {
      await click()
    } finally {
      entry.finishedAt = Date.now()
      mark('tap-returned', {
        kind,
        startedAt: entry.startedAt,
        finishedAt: entry.finishedAt,
      })
    }
  }
  /** `waitForExist` on the keyboard, with a checkpoint every three seconds while the trace is on. */
  async function waitForKeyboard(
    keyboard: ReturnType<typeof browser.$>,
    phase: string,
  ) {
    if (!trace) {
      await keyboard.waitForExist({timeout: 15_000})
      return
    }
    const startedAt = Date.now()
    const deadline = startedAt + 15_000
    let nextCheckpoint = 3000
    for (;;) {
      const exists = await keyboard.isExisting()
      const elapsed = Date.now() - startedAt
      if (elapsed >= nextCheckpoint) {
        await checkpoint(`${phase}-wait-${nextCheckpoint / 1000}s`)
        // Diagnostic commands can exceed a sampling interval. Never queue overlapping commands.
        nextCheckpoint =
          (Math.floor((Date.now() - startedAt) / 3000) + 1) * 3000
      }
      if (exists) {
        return
      }
      if (Date.now() >= deadline) {
        throw new Error('Keyboard did not appear within 15000 ms')
      }
      await pause(Math.min(500, deadline - Date.now()))
    }
  }
  async function web() {
    context.signal.throwIfAborted()
    if (!webContext) {
      const contexts = (await browser.getContexts()) as Array<
        string | {id: string}
      >
      const ids = contexts.map((entry) =>
        typeof entry === 'string' ? entry : entry.id,
      )
      webContext = ids.find((id) => id.startsWith('WEBVIEW')) ?? ''
    }
    await browser.switchContext(webContext)
  }
  async function native() {
    context.signal.throwIfAborted()
    await browser.switchContext('NATIVE_APP')
  }
  /**
   * Run `script` in the page until it returns something other than `null`, which it returns while the
   * page is between `disconnect` and `connectJar`: checks {@link CONNECTED_POLL_MS} apart for up to
   * {@link CONNECTED_MS}, then `NOT_CONNECTED`. An exception the page throws fails at once.
   */
  async function whenConnected(
    script: string,
    ...args: unknown[]
  ): Promise<unknown> {
    const deadline = Date.now() + CONNECTED_MS
    for (;;) {
      await web()
      const reply: unknown = await browser.execute(script, ...args)
      if (reply !== null) {
        return reply
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error(NOT_CONNECTED)
      }
      await pause(Math.min(CONNECTED_POLL_MS, remaining))
    }
  }
  /** The page's state, or `null` while it is not connected. */
  async function stateNow(): Promise<PageState | null> {
    await web()
    const serialized: unknown = await browser.execute(STATE)
    return serialized === null ? null : parseState(serialized)
  }
  function parseState(serialized: unknown): PageState {
    if (typeof serialized !== 'string') {
      throw new Error('Safari returned no serialized page state')
    }
    return JSON.parse(serialized)
  }
  /**
   * Poll the page's state every {@link COMMIT_POLL_MS} until `committed` holds, for up to
   * {@link COMMIT_MS}. A page that is not connected is waited for up to {@link CONNECTED_MS} since it was
   * first seen disconnected, counting the time already spent, then `NOT_CONNECTED`. At the deadline it reads
   * once more, since the last answer may predate a re-mounted field. An exception the page throws or the
   * test's abort fails at once.
   */
  async function waitForCommit(committed: (state: PageState) => boolean) {
    const deadline = Date.now() + COMMIT_MS
    let disconnectedSince: number | undefined
    let readAgain = true
    for (;;) {
      const now = await stateNow()
      if (now !== null && committed(now)) {
        return
      }
      const at = Date.now()
      if (now === null) {
        disconnectedSince ??= at
      } else {
        disconnectedSince = undefined
      }
      const remaining =
        disconnectedSince === undefined
          ? deadline - at
          : disconnectedSince + CONNECTED_MS - at
      if (remaining <= 0 && now !== null && readAgain) {
        readAgain = false
        // The answer may predate a field that re-mounted while it was in flight, so read once more.
        const last = await stateNow()
        if (last !== null && committed(last)) {
          return
        }
        if (last === null) {
          disconnectedSince = Date.now()
          continue
        }
      }
      if (remaining <= 0) {
        throw new Error(
          now === null
            ? NOT_CONNECTED
            : `the page did not record the step's input within ${COMMIT_MS} ms`,
        )
      }
      await pause(Math.min(COMMIT_POLL_MS, remaining))
    }
  }
  /** The page's boundary, waiting for a page that is not connected, unless `wait` is false. */
  async function boundary(wait = true) {
    const script = `const boundary = ${FIELD_BOUNDARY}; return boundary === null ? null : JSON.stringify(boundary)`
    const serialized = wait
      ? await whenConnected(script)
      : await web().then(() => browser.execute(script))
    if (typeof serialized !== 'string') {
      throw new Error('Safari returned no serialized page boundary')
    }
    const reply: {state: PageState; selection: unknown; focused: unknown} =
      JSON.parse(serialized)
    return {
      state: reply.state,
      selection: graphemeSelection(reply.selection),
      focused: typeof reply.focused === 'boolean' ? reply.focused : null,
    }
  }
  /** Wait `milliseconds`, rejecting at once with the test's abort reason when it aborts. */
  function pause(milliseconds: number) {
    const {signal} = context
    return new Promise<void>((resolve, reject) => {
      // A command awaited just before can finish after the abort event already fired.
      if (signal.aborted) {
        reject(signal.reason)
        return
      }
      const onAbort = () => {
        clearTimeout(timer)
        reject(signal.reason)
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, milliseconds)
      signal.addEventListener('abort', onAbort, {once: true})
    })
  }
  /**
   * Poll the started action's outcome every {@link PAGE_ACTION_POLL_MS} until it settled or the page lost
   * it, for up to {@link PAGE_ACTION_SECONDS}. Unlike `browser.waitUntil`, which keeps polling through a
   * failed poll until its timeout, it stops with the test's abort reason as soon as the test aborts.
   */
  async function pollPageAction(action: string): Promise<PageActionOutcome> {
    const deadline = Date.now() + PAGE_ACTION_SECONDS * 1000
    for (;;) {
      context.signal.throwIfAborted()
      const serialized: unknown = await browser.execute(PAGE_ACTION_OUTCOME)
      context.signal.throwIfAborted()
      const outcome: PageActionOutcome =
        typeof serialized === 'string' ? JSON.parse(serialized) : null
      if (outcome === null || outcome.settled) {
        return outcome
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error(
          `page action ${pyRepr(action)} did not settle within ${PAGE_ACTION_SECONDS} seconds`,
        )
      }
      await pause(Math.min(PAGE_ACTION_POLL_MS, remaining))
    }
  }
  /**
   * Await the page's `action` with `args`. It fails with a `PageExceptionError` when the action throws or
   * the page has none by that name.
   */
  async function pageAction(action: string, args: Json) {
    await whenConnected(START_PAGE_ACTION, action, args)
    const settled = await pollPageAction(action)
    if (settled === null) {
      throw new Error(
        `page action ${pyRepr(action)} lost its outcome: the page navigated while it ran`,
      )
    }
    if (settled.error !== undefined) {
      const expression = `window.__thumbjar.action(${JSON.stringify(action)}, ${JSON.stringify(args)})`
      throw new PageExceptionError(
        `Uncaught in \`${expression.slice(0, 60)}\`: ${settled.error}`,
      )
    }
  }
  /**
   * Scratch diagnosis probe for #78, not for merge: one native source written to the dump under `tag`, or
   * nothing while THUMBJAR_DUMP is unset. A read that fails is recorded and swallowed, so the dump never
   * changes what the step does or how it fails.
   */
  async function dumpTapSource(tag: string) {
    if (!process.env.THUMBJAR_DUMP) {
      return
    }
    try {
      await native()
      dumpSource(
        (await browser.execute('mobile: source', {
          format: 'xml',
          excludedAttributes: 'visible,accessible,index,traits,enabled',
        })) as string,
        tag,
      )
    } catch (error) {
      dumpEvent('dumpfail', `${tag} ${JSON.stringify(String(error))}`)
    }
  }
  async function tap(name: string) {
    await native()
    // The source the lookup below is about to search, so a tap that finds no key leaves behind what the
    // keyboard showed when it started looking as well as when it gave up.
    // `dumpTapSource` switches to the native context itself, and with the dump off it returns at once, so
    // the lookup below runs in the context the `native()` above left, exactly as it does without the dump.
    const tag = dumpKeyTag(name)
    await dumpTapSource(`tap_${tag}_before`)
    const key = browser.$(
      `-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND name ==[c] ${JSON.stringify(name)}`,
    )
    try {
      await key.waitForExist({timeout: 5000})
    } catch (error) {
      dumpEvent('tapkey', `${JSON.stringify(name)} gaveup`)
      await dumpTapSource(`tap_${tag}_gaveup`)
      throw error
    }
    dumpEvent('tapkey', `${JSON.stringify(name)} found`)
    activeKeys?.push(name)
    await key.click()
  }
  try {
    const missing =
      keyMap &&
      options.steps
        .flatMap((step) => (step.type === 'type' ? graphemes(step.text) : []))
        .find(
          (character) =>
            !iosSpaceTypes(character, options.keyboard) &&
            !hasCharacter(keyMap.pages, character),
        )
    if (missing !== undefined) {
      const error = new KeyUnavailableError(
        `The iOS keyboard has no key for ${JSON.stringify(missing)} on any page thumbjar can see.`,
      )
      records.push(...failedStepRecords(options.steps, 0, String(error), []))
      throw withStepRecords(error, records)
    }
    browser = await remote({
      hostname: '127.0.0.1',
      port: 4723,
      logLevel: 'warn',
      connectionRetryTimeout: SESSION_START_MS,
      // No transport retries. A second `POST /session` would abandon a WebDriverAgent launch still in
      // progress and ask for another session on the same simulator, which fails while the first one holds
      // WebDriverAgent; a re-sent tap request would type its key twice.
      connectionRetryCount: 0,
      capabilities: {
        ...safariCapabilities(),
        // Scratch diagnosis probe, not for merge: Xcode's log says what WebDriverAgent did around the tap.
        ...(trace ? {'appium:showXcodeLog': true} : {}),
      },
    })
    mark('session-open', {sessionId: browser.sessionId})
    await browser.updateSettings(keyboardSettings)
    const settings = (await browser.getSettings()) as Record<string, unknown>
    const unapplied = Object.entries(keyboardSettings).filter(
      ([name, value]) => settings[name] !== value,
    )
    if (unapplied.length > 0) {
      throw new Error(
        `WebDriverAgent did not apply the keyboard settings: ${unapplied
          .map(
            ([name, value]) =>
              `${name} is ${String(settings[name])}, not ${String(value)}`,
          )
          .join(', ')}`,
      )
    }
    await web()
    if (trace) {
      // Safari's pid as Appium sees it, the first time the probe can read it.
      try {
        await native()
        mark('active-app', {
          info: await browser.execute('mobile: activeAppInfo'),
        })
      } catch (error) {
        mark('active-app', {error: String(error)})
      }
      await web()
    }
    mark('url-sent', {url: openedPageUrl(options.url)})
    await browser.url(openedPageUrl(options.url))
    const loadedAt = Date.now()
    mark('page-loaded')
    await installFocusTrace('page-loaded')
    let field: WebdriverIO.Element | null = null
    await browser.waitUntil(
      async () => (field = await browser.execute(readyField)) !== null,
      {timeout: 20_000, timeoutMsg: NOT_CONNECTED},
    )
    if (field === null) {
      throw new Error(NOT_CONNECTED)
    }
    if (trace) {
      // The page may have navigated since the install above, which would take the trace with it, so this
      // puts it back when it has gone rather than calling a function that is no longer there.
      await installFocusTrace('before-web-click')
      await checkpoint('before-web-click')
      await web()
    }
    mark('first-tap', {msSincePageLoad: Date.now() - loadedAt})
    await setupClick('web', () => browser.$(field!).click())
    await markPageEvents('web-click')
    if (trace) {
      await pause(1000)
      await checkpoint('after-web-click-1s')
    }
    await native()
    const keyboard = browser.$('//XCUIElementTypeKeyboard')
    try {
      await waitForKeyboard(keyboard, 'web')
    } catch {
      await setupClick('native-textview', () =>
        browser.$(textViewSelector).click(),
      )
      await markPageEvents('native-textview-click')
      await checkpoint('after-native-textview-click')
      await waitForKeyboard(keyboard, 'native')
    }
    await markPageEvents('keyboard-up')
    await web()
    if ((await browser.execute(focusField)) === false) {
      throw new Error(NOT_CONNECTED)
    }
    const nativeKeys = nativeKeyboard(browser, native)
    await selectIosLayout(
      nativeKeys,
      iosKeyboard(options.keyboard).layout,
      enabledKeyboards(),
    )
    let last = await boundary()
    const firstEvent = last.state.events.length
    for (const [index, step] of options.steps.entries()) {
      const previousEvents = last.state.events.length
      const keys: string[] = []
      activeKeys = keys
      try {
        if (step.type === 'page') {
          await pageAction(step.name, step.args ?? null)
        } else if (step.type === 'enter') {
          // No page event is required: a single-line field, a keydown handler or the keyboard itself may
          // consume Return. The boundary below records what the page did.
          await tap('Return')
          await pause(SETTLE_MS)
        } else if (step.type === 'backspace') {
          for (let press = 0; press < (step.times ?? 1); press++) {
            await tap('delete')
          }
          await pause(SETTLE_MS)
        } else if (step.type === 'type') {
          if (!keyMap) {
            throw new Error('Unsupported iOS step')
          }
          const map = keyMap
          await typeIosText(
            {
              ...nativeKeys,
              async input() {
                // `null` while the page is between `disconnect` and `connectJar`, which this waits out.
                const serialized = await whenConnected(
                  `const input = ${READ_TAP_INPUT}; return input === null ? null : JSON.stringify(input)`,
                )
                if (typeof serialized !== 'string') {
                  throw new Error('Safari returned no serialized page input')
                }
                return JSON.parse(serialized) as TapInput
              },
            },
            map,
            step.text,
            (key) => activeKeys?.push(key.label),
            () => {
              invalidateKeyMap(map.cacheFile, iosKeyMapDirectory())
            },
          )
          await pause(SETTLE_MS)
        } else {
          if (step.type !== 'compose') {
            throw new Error('Unsupported iOS step')
          }
          const word = {
            letters: step.letters,
            candidate:
              typeof step.commit === 'object'
                ? step.commit.candidate
                : undefined,
          }
          for (const letter of word.letters) {
            await tap(letter)
          }
          await native()
          const candidate =
            word.candidate === undefined
              ? undefined
              : browser.$(
                  `-ios predicate string:type == "XCUIElementTypeCell" AND name == ${JSON.stringify(word.candidate)}`,
                )
          let candidateExists = candidate ? await candidate.isExisting() : false
          if (candidate) {
            for (let check = 0; check < 6 && !candidateExists; check++) {
              await sleep(0.5)
              context.signal.throwIfAborted()
              candidateExists = await candidate.isExisting()
            }
          }
          if (candidate && candidateExists) {
            keys.push(word.candidate!)
            await candidate.click()
          } else if (word.candidate !== undefined) {
            const candidates = await browser
              .$$('//XCUIElementTypeCell')
              .map((cell) => cell.getAttribute('name'))
            throw new Error(
              `iOS keyboard did not offer the candidate ${pyRepr(word.candidate)} in step ${index + 1}, candidates ${pyRepr(candidates)}`,
            )
          } else {
            await tap('space')
            if (composes(options.keyboard) && word.letters.length > 0) {
              // Japanese Space selects a conversion; Return commits it on the simulator.
              await tap('Return')
            }
          }
          const committed = (state: PageState) => {
            const events = state.events.slice(previousEvents)
            return options.keyboard === 'ja-JP'
              ? events.some((event) => event.type === 'compositionend')
              : events.filter(
                  (event) =>
                    event.type === 'input' ||
                    (event.type === 'beforeinput' &&
                      event.defaultPrevented === true),
                ).length >=
                  word.letters.length + 1
          }
          await waitForCommit(committed)
        }
        last = await boundary()
        records.push({
          type: step.type,
          status: 'done',
          textAfter: last.state.text,
          selectionAfter: last.selection,
          focusedAfter: last.focused,
          ...(Object.hasOwn(last.state, 'state')
            ? {stateAfter: last.state.state}
            : {}),
          events: last.state.events.slice(previousEvents),
          keys: [...keys],
        })
      } catch (error) {
        if (error instanceof PageExceptionError) {
          onPageException?.(error)
        }
        // Diagnostics of the failed step, read once: a page that is not connected has none.
        const after = await boundary(false).catch(() => undefined)
        const failed = failedStepRecords(
          options.steps,
          index,
          String(error),
          keys,
        )
        Object.assign(failed[0]!, {
          textAfter: after?.state.text ?? null,
          selectionAfter: after?.selection ?? null,
          focusedAfter: after?.focused ?? null,
          ...(after && Object.hasOwn(after.state, 'state')
            ? {stateAfter: after.state.state}
            : {}),
          events: after?.state.events.slice(previousEvents) ?? [],
        })
        records.push(...failed)
        throw withStepRecords(error, records)
      }
    }
    const run: Run = {
      steps: records,
      text: last.state.text,
      selection: last.selection,
      events: last.state.events.slice(firstEvent),
      ...(Object.hasOwn(last.state, 'state') ? {state: last.state.state} : {}),
    }
    result.run = run
    return run
  } catch (error) {
    result.error = String(error)
    throw error
  } finally {
    onTaps?.(
      records
        .filter((record) => record.status !== 'skipped')
        .map((record) => ({keys: record.keys, events: record.events})),
      records,
    )
    if (browser) {
      // Scratch diagnosis probe, not for merge: the last read of the page's events, so a session that
      // failed before its first step still leaves the cancel signature behind.
      await markPageEvents('session-end').catch(() => {})
      mark('session-end')
      try {
        await browser.switchContext('NATIVE_APP')
        writeArtifact(`${artifact}.xml`, await browser.getPageSource())
        await browser.saveScreenshot(`${artifact}.png`)
        recordArtifact(`${artifact}.png`)
      } catch (error) {
        result.captureError = String(error)
      }
    }
    try {
      await browser?.deleteSession()
    } catch (error) {
      result.cleanupError = String(error)
    }
    writeArtifact(`${artifact}.json`, JSON.stringify(result, null, 2))
  }
}

/**
 * Why the simulator cannot drive the case, naming each step it cannot drive, or `undefined` when it can drive
 * every step. A `type` step needs the key map the global setup provides, `mapped`.
 */
export function simulatorUnsupportedNote(
  options: ResolvedRunOptions,
  mapped: boolean,
): string | undefined {
  return cannotDriveNote('The iOS keyboard', options.steps, (step) => {
    if (
      step.type === 'page' ||
      step.type === 'enter' ||
      step.type === 'backspace'
    ) {
      return undefined
    }
    return step.type === 'type'
      ? !mapped
        ? 'iOS simulator types `text` through the key map the global setup provides, and it provided none'
        : // The same rules as Android for which text a keyboard can type, with every character mapped.
          unsupportedReason(step, options.keyboard, true)
      : !/^[a-z]*$/.test(step.letters)
        ? 'iOS simulator supports lowercase a-z letter keys only'
        : step.commit === 'none'
          ? 'iOS simulator does not support uncommitted composition'
          : composes(options.keyboard) && step.letters === ''
            ? 'iOS simulator: Japanese words need letters'
            : !composes(options.keyboard) && typeof step.commit === 'object'
              ? 'iOS backend does not pick English candidates'
              : undefined
  })
}
