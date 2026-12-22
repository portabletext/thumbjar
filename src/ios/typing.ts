import {join} from 'node:path'
import {remote} from 'webdriverio'
import type {CaretRead, GlyphRead, PageRead, Touches} from '../caret-page.ts'
import {
  CARET_KEY,
  iosFrame,
  READ_CARET,
  readTargetExpression,
  tapCaret,
  tapPage,
  LONG_PRESS_MS,
  PAGE_ARRIVAL,
  TOUCH_ENDS,
  SETTLE,
  TOUCHES,
  touchGlyph,
  type CaretBackend,
  type GlyphBackend,
} from '../caret.ts'
import {composing, lastComposition, trailingEnds} from '../composition.ts'
import {iosCoverage} from '../coverage.ts'
import {PageExceptionError} from '../device/cdp.ts'
import {openedPageUrl} from '../device/page-url.ts'
import {
  phase,
  pyRepr,
  recordArtifact,
  sleep,
  writeArtifact,
} from '../device/util.ts'
import {claimArtifactName, type DeviceTest} from '../driver.ts'
import {unsupportedReason} from '../gboard/support.ts'
import {
  FIELD_BOUNDARY,
  NOT_CONNECTED,
  failedStepRecords,
  withStepRecords,
  type StepTaps,
} from '../gboard/typing.ts'
import {graphemeSelection} from '../graphemes.ts'
import {
  hasCharacter,
  invalidateKeyMap,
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
import {
  appiumEndpoint,
  keyboardSettings,
  safariCapabilities,
} from './capabilities.ts'
import {focusField, readyField} from './field.ts'
import {
  iosKeyboardGrid,
  iosSpaceKey,
  iosSpaceTypes,
  typeIosText,
  type IosKeys,
} from './key-map.ts'
import {iosKeyMapDirectory, nativeKeyboard} from './keys.ts'
import {requirePortrait} from './orientation.ts'
import {KEYBOARD_TIP_BUTTON, SAFARI_TIP_BUTTON} from './tips.ts'

type PageState = {text: string | null; events: PageEvent[]; state?: Json}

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
 * page did, as Android's `settle` in `src/gboard/typing.ts` waits 1.5 seconds after each step. A Japanese
 * compose step waits it out after its Space too, since what the page recorded by then decides whether the
 * step taps Return.
 */
const SETTLE_MS = 1500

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
  /** The page's state, waiting for a page that is not connected. */
  async function connectedState(): Promise<PageState> {
    return parseState(await whenConnected(STATE))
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
  /**
   * Where a step's own events start in `events`, the page's log: `previousEvents`, the length the log had
   * at the boundary before the step, moved past any {@link trailingEnds} the step before it is still
   * closing. iOS closes a composition twice when a candidate commits a word into an empty field, and the
   * second end can reach the page after the boundary was read, so the length alone would put the rest of
   * one composition at the head of the next step. The condition is read off the events themselves, so a
   * step waits no longer for one.
   */
  function stepStart(events: PageEvent[], previousEvents: number) {
    return previousEvents + trailingEnds(events, previousEvents)
  }
  /**
   * Give the events the log has gained at `previousEvents` back to the step that is still closing a
   * composition with them, the {@link trailingEnds} of the one that closed just before the cut, and answer
   * where the step's own events start: past them, or at `previousEvents` when no record holds the end they
   * close, as for a composition the page closed before the run's first boundary.
   *
   * The record that holds them is the last one that holds a composition event, which is where the rest of
   * their composition is. It is not always the record before this step's: a step the page recorded nothing
   * for, a page step that only reads, pushes a record with no events at all, and a late end that crosses it
   * still belongs to the composition two steps back.
   */
  function closeTrailingEnds(events: PageEvent[], previousEvents: number) {
    const start = stepStart(events, previousEvents)
    const composed = lastComposition(records)
    if (start === previousEvents || !composed) {
      return previousEvents
    }
    composed.events = [
      ...composed.events,
      ...events.slice(previousEvents, start),
    ]
    return start
  }
  /**
   * The step's own events in `events`, the page's log, for the record the step is about to push: what the
   * log holds from the cut {@link closeTrailingEnds} moves to. The page is read once per step after the
   * taps, so this runs once per step and each event reaches exactly one record.
   */
  function recordedEvents(events: PageEvent[], previousEvents: number) {
    return events.slice(closeTrailingEnds(events, previousEvents))
  }
  /**
   * The events of a step that failed, for its record: its {@link recordedEvents}, or every event since its
   * boundary when the late end of a composition sits where neither step can be given it. The step fails
   * with that refusal or with its own fault, and its record keeps what the page recorded either way.
   */
  function failedEvents(events: PageEvent[], previousEvents: number) {
    try {
      return recordedEvents(events, previousEvents)
    } catch {
      return events.slice(previousEvents)
    }
  }
  /**
   * Whether the step still holds a composition open: the page recorded a `compositionstart` since
   * `stepEvents`, its boundary before the step, with no `compositionend` after it. The iOS keyboard writes
   * a Japanese word into a composition, so this is what says whether the word is half-typed, and the page's
   * own events are what says it: on iOS 26.2 the Return key reads 改行 whether or not one is open (run
   * 48818576912), so its label answers nothing.
   *
   * The Space before it records its events a moment after the tap answered, and in a burst: a read taken
   * too early would still show the composition the letters opened, and one taken between the burst's
   * events a conversion that has not finished. So the caller settles {@link SETTLE_MS} after the tap
   * first, as an enter or a backspace step does, and this reads once after it. A Space whose events have
   * not arrived by then leaves a composition open here, which is what Space does on this keyboard anyway.
   */
  async function stillComposing(previousEvents: number) {
    const state = await connectedState()
    return composing(
      state.events.slice(stepStart(state.events, previousEvents)),
    )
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
  async function tap(name: string) {
    await native()
    const key = browser.$(
      `-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND name ==[c] ${JSON.stringify(name)}`,
    )
    await key.waitForExist({timeout: 5000})
    activeKeys?.push(name)
    await key.click()
  }
  async function tapComposeSpace(keyboard: IosKeys) {
    let grid: ReturnType<typeof iosKeyboardGrid> = []
    await browser.waitUntil(
      async () => {
        grid = iosKeyboardGrid(await keyboard.source())
        return grid.length > 0
      },
      {
        timeout: 5000,
        timeoutMsg:
          'iOS showed no keyboard grid within 5000 ms for the space commit.',
      },
    )
    const space = iosSpaceKey(grid)
    if (!space) {
      throw new Error(
        `iOS showed no single space key between more and Return, or between the two more keys on iPad, for the space commit; the keyboard showed ${pyRepr(grid.map(({id}) => id))}.`,
      )
    }
    activeKeys?.push('space')
    await keyboard.tapAt(...space.center)
  }
  /**
   * Tap the globe, which cycles keyboards. iOS names the key in the simulator's own language, so a
   * simulator set to Japanese has 次のキーボード and no 'Next keyboard'. The first globe tap on a
   * simulator nobody has used opens iOS's keyboard tip, so the tap dismisses the tips after it.
   */
  async function tapGlobe() {
    await native()
    const globe = browser.$(
      '-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND (name ==[c] "Next keyboard" OR name ==[c] "次のキーボード")',
    )
    await globe.waitForExist({timeout: 5000})
    await globe.click()
    await dismissTips()
  }
  /**
   * Close the one-time tips iOS and Safari put over the keyboard on a simulator nobody has used yet.
   * They swallow every tap that follows: the key is still found and clicked, and types nothing. Each tip
   * is one existence check, which WebDriverAgent answers from the hierarchy it already has, so a
   * simulator past its first use pays two queries and no wait.
   */
  async function dismissTips() {
    await native()
    for (const selector of [KEYBOARD_TIP_BUTTON, SAFARI_TIP_BUTTON]) {
      const button = browser.$(selector)
      if (await button.isExisting()) {
        await button.click()
      }
    }
  }
  /**
   * Whether the page saw nothing of the taps a step has sent: read once, its text is still `text` and it
   * has recorded only releases or uncancelled `keydown`s past the cut. A key that arrived and typed nothing
   * is as lost as one that never arrived, but a key the page cancelled is one the page consumed. A page
   * that is not connected cannot say, and is no reason to blame the keys.
   *
   * Reading the page switches to the webview, where a query for a key, a candidate or a tip searches the
   * page and finds nothing, so this leaves the session native again. Every caller is on a native path.
   */
  async function sawNoInput(text: string | null, previousEvents: number) {
    const now = await stateNow().catch(() => null)
    await native()
    return (
      now !== null &&
      now.text === text &&
      now.events
        .slice(stepStart(now.events, previousEvents))
        .every(
          (event) =>
            event.type === 'keyup' ||
            (event.type === 'keydown' && event.defaultPrevented !== true),
        )
    )
  }
  /**
   * The fault of a step the page saw nothing of. It says what was read, not what caused it: a tap that
   * lands on something over the keyboard still finds its key and answers 200, so the driver has no sight
   * of where the tap went, only of what the page did and did not record.
   */
  function noInput(keys: string[], position: number) {
    return new Error(
      `the keys ${keys.join(' ')} typed nothing in step ${position}: the page recorded no input from them; something may be covering the iOS keyboard`,
    )
  }
  /**
   * The caret tap on iOS: the page and its caret in the web context, Safari's hierarchy and the tap through
   * `native`, the keyboard's own native source and taps. The tap's label goes into the step's `keys` before the
   * tap, which is what marks an iOS call's input sent.
   */
  function iosCaret(keys: string[], native: IosKeys): CaretBackend {
    return {
      read: async () =>
        JSON.parse(
          String(
            await whenConnected(
              `const read = ${READ_CARET}; return read === null ? null : JSON.stringify(read)`,
            ),
          ),
        ) as CaretRead,
      frame: async () => iosFrame(await native.source()),
      unit: () => 1,
      markSent: () => {
        keys.push(CARET_KEY)
      },
      tap: ([x, y]) => native.tapAt(x, y),
      touchEnds: async () => {
        await web()
        const count: unknown = await browser.execute(`return ${TOUCH_ENDS}`)
        return typeof count === 'number' ? count : null
      },
      selection: async () => (await boundary()).selection,
      pause,
      stopped: () => context.signal.aborted,
      log: phase,
    }
  }
  /**
   * Native gestures on a grapheme on iOS: the page in the web context, Safari's hierarchy and the touch
   * through `native`, the keyboard's own native source, taps and holds. The touch's label goes into the step's
   * `keys` before the touch, which is what marks an iOS call's input sent.
   */
  function iosGlyph(
    keys: string[],
    native: ReturnType<typeof nativeKeyboard>,
  ): GlyphBackend {
    return {
      read: async (at) =>
        JSON.parse(
          String(
            await whenConnected(
              `const read = ${readTargetExpression(at)}; return read === null ? null : JSON.stringify(read)`,
            ),
          ),
        ) as GlyphRead,
      frame: async () => iosFrame(await native.source()),
      unit: () => 1,
      markSent: (label) => {
        keys.push(label)
      },
      touch: ([x, y], gesture) =>
        gesture === 'doubleTap'
          ? native.doubleTapAt(x, y)
          : gesture === 'longPress'
            ? native.holdAt(x, y, LONG_PRESS_MS / 1000)
            : native.tapAt(x, y),
      touches: async () => {
        await web()
        const serialized: unknown = await browser.execute(
          `const touches = ${TOUCHES}; return touches === null ? null : JSON.stringify(touches)`,
        )
        return typeof serialized === 'string'
          ? (JSON.parse(serialized) as Touches)
          : null
      },
      settle: async () => {
        await web()
        const mark: unknown = await browser.execute(`return ${SETTLE}`)
        return typeof mark === 'number' ? mark : null
      },
      selection: async () => (await boundary()).selection,
      pause,
      stopped: () => context.signal.aborted,
      log: phase,
    }
  }
  try {
    browser = await remote({
      // The Appium `thumbjar run` found or started, and the simulator it prepared, both from the session.
      ...appiumEndpoint(options.appiumUrl),
      logLevel: 'warn',
      connectionRetryTimeout: SESSION_START_MS,
      // No transport retries. A second `POST /session` would abandon a WebDriverAgent launch still in
      // progress and ask for another session on the same simulator, which fails while the first one holds
      // WebDriverAgent; a re-sent tap request would type its key twice.
      connectionRetryCount: 0,
      capabilities: safariCapabilities(options),
    })
    await requirePortrait(browser, options.udid)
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
    const probeUrl = process.env.THUMBJAR_PROBE_BUST === "1" ? openedPageUrl(options.url) + (openedPageUrl(options.url).includes("?") ? "&" : "?") + "probe=" + Date.now() : openedPageUrl(options.url)
    const probeBefore = await browser.execute(() => { const w = window as any; return {nonce: w.__probeNonce ?? null, origin: performance.timeOrigin, href: location.href, ready: document.readyState, wdc: Object.keys((document as any).$wdc_ ?? {}).length} })
    await browser.url(probeUrl)
    const probeAfter = await browser.execute(() => { const w = window as any; const prev = w.__probeNonce ?? null; if (!w.__probeNonce) { w.__probeNonce = Math.random().toString(36).slice(2); w.addEventListener("pageshow", (e: any) => { w.__probePersisted = e.persisted }) } const nav = performance.getEntriesByType("navigation")[0] as any; return {prevNonce: prev, nonce: w.__probeNonce, origin: performance.timeOrigin, navType: nav?.type ?? null, persisted: w.__probePersisted ?? null, href: location.href, ready: document.readyState, wdc: Object.keys((document as any).$wdc_ ?? {}).length} })
    console.log("PROBE-DOC " + JSON.stringify({before: probeBefore, after: probeAfter}))
    let field: WebdriverIO.Element | null = null
    await browser.waitUntil(
      async () => (field = await browser.execute(readyField)) !== null,
      {timeout: 20_000, timeoutMsg: NOT_CONNECTED},
    )
    if (field === null) {
      throw new Error(NOT_CONNECTED)
    }
    await native()
    const firstTap = {
      safariTip: (await browser.$(SAFARI_TIP_BUTTON).isExisting())
        ? 'on screen'
        : 'not on screen',
      focused: 'no tap',
    }
    // Recorded before the tap, so a session whose keyboard never comes up still says what was over the
    // page when the tap landed. `focused` names a tap only once the keyboard came up after it.
    result.firstTap = firstTap
    await web()
    console.log("PROBE-FIELD " + JSON.stringify(field))
    await browser.$(field).click()
    await native()
    const keyboard = browser.$('//XCUIElementTypeKeyboard')
    try {
      await keyboard.waitForExist({timeout: 15_000})
      firstTap.focused = 'first tap'
    } catch {
      await browser
        .$('(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]')
        .click()
      await keyboard.waitForExist({timeout: 15_000})
      firstTap.focused = 'fallback tap'
    }
    phase(
      `first tap: Safari tip ${firstTap.safariTip}, focused by the ${firstTap.focused}`,
    )
    await web()
    if ((await browser.execute(focusField)) === false) {
      throw new Error(NOT_CONNECTED)
    }
    await dismissTips()
    for (let attempt = 0; attempt < 5; attempt++) {
      const japanese =
        (await browser
          .$(
            '-ios predicate string:type == "XCUIElementTypeKey" AND name == "delete"',
          )
          .getAttribute('label')) === '削除'
      if (japanese === composes(options.keyboard)) {
        break
      }
      await tapGlobe()
    }
    await browser.waitUntil(
      async () => {
        const label = await browser
          .$(
            '-ios predicate string:type == "XCUIElementTypeKey" AND name == "delete"',
          )
          .getAttribute('label')
        return composes(options.keyboard) ? label === '削除' : label !== '削除'
      },
      {timeout: 5000},
    )
    const nativeKeys = nativeKeyboard(browser, native)
    let last = await boundary()
    const firstEvent = last.state.events.length
    for (const [index, step] of options.steps.entries()) {
      const previousEvents = last.state.events.length
      const keys: string[] = []
      activeKeys = keys
      try {
        if (step.type === 'page') {
          await pageAction(step.name, step.args ?? null)
        } else if (step.type === 'tapCaret') {
          await tapCaret(iosCaret(keys, nativeKeys))
        } else if (step.type === 'tapPage') {
          const glyph = iosGlyph(keys, nativeKeys)
          await tapPage(
            {
              ...iosCaret(keys, nativeKeys),
              touches: glyph.touches,
              settle: glyph.settle,
              markSent: (label) => keys.push(label),
              read: async (selector) =>
                JSON.parse(
                  String(
                    await whenConnected(
                      `const read = ${readTargetExpression(selector)}; return read === null ? null : JSON.stringify(read)`,
                    ),
                  ),
                ) as PageRead,
              unit: () => 1,
              sources: () => nativeKeys.pageSources(),
              frame: iosFrame,
              coverage: iosCoverage,
              arrived: async () => {
                await web()
                const arrived: unknown = await browser.execute(
                  `return ${PAGE_ARRIVAL}`,
                )
                return typeof arrived === 'boolean' ? arrived : null
              },
            },
            step.selector,
          )
        } else if (
          step.type === 'tap' ||
          step.type === 'doubleTap' ||
          step.type === 'longPress'
        ) {
          await touchGlyph(iosGlyph(keys, nativeKeys), step.at, step.type)
        } else if (step.type === 'enter') {
          // No page event is required: a single-line field, a keydown handler or the keyboard itself may
          // consume Return. The boundary below records what the page did.
          await tap('Return')
          await pause(SETTLE_MS)
        } else if (step.type === 'backspace') {
          const deleting =
            (last.state.text ?? '') !== '' &&
            // Delete before the first character is a no-op the page records nothing for, as is Delete in
            // an empty field. A page that reports no selection cannot say where the caret is, which may be
            // before the first character, so nothing it then records is held against the keys.
            last.selection !== null &&
            (last.selection.anchor > 0 || last.selection.focus > 0)
          for (let press = 0; press < (step.times ?? 1); press++) {
            await tap('delete')
          }
          await pause(SETTLE_MS)
          if (deleting && (await sawNoInput(last.state.text, previousEvents))) {
            throw noInput(keys, index + 1)
          }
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
              composing: async () => composing((await connectedState()).events),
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
            // The keyboard offers candidates for what it received. When the page saw none of the letters
            // either, the keys are what went wrong, not the keyboard's dictionary. The polls above have
            // already given the page 3 seconds, so this read needs no wait of its own.
            if (await sawNoInput(last.state.text, previousEvents)) {
              throw noInput(keys, index + 1)
            }
            const candidates = await browser
              .$$('//XCUIElementTypeCell')
              .map((cell) => cell.getAttribute('name'))
            throw new Error(
              `iOS keyboard did not offer the candidate ${pyRepr(word.candidate)} in step ${index + 1}, candidates ${pyRepr(candidates)}`,
            )
          } else {
            await tapComposeSpace(nativeKeys)
            if (composes(options.keyboard) && word.letters.length > 0) {
              // Let the Space's events reach the page before reading them, as an enter step does after its
              // own tap, since what they say decides the next tap.
              await pause(SETTLE_MS)
              if (await stillComposing(previousEvents)) {
                // Space converted the word and left the composition open, which Return commits on the
                // simulator. Return with nothing open would type a newline into the field instead.
                await tap('Return')
              }
            }
          }
          const committed = (state: PageState) => {
            const events = state.events.slice(
              stepStart(state.events, previousEvents),
            )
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
          try {
            await waitForCommit(committed)
          } catch (error) {
            // The 5 seconds of polls have passed, so one read says whether the page received any of the
            // step at all. None of it is the keys, not a page that recorded the input and committed late.
            if (await sawNoInput(last.state.text, previousEvents)) {
              throw noInput(keys, index + 1)
            }
            throw error
          }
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
          events: recordedEvents(last.state.events, previousEvents),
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
          events: after ? failedEvents(after.state.events, previousEvents) : [],
        })
        records.push(...failed)
        throw withStepRecords(error, records)
      }
    }
    // The last step's composition can still be closing when it reads its boundary, and no step after it
    // reads the page. One read of the events after the last step catches an end that landed behind that
    // boundary and gives it to the step whose composition it closes. The read is not waited for and a read
    // that fails does not fail the run: a page that is gone or not connected answers nothing and leaves the
    // run as read.
    // The test's abort during the read still ends the run with its reason.
    // An end that reaches the page after this read is outside the run, since nothing reads the page again.
    // An end behind the last step's key fails that step as it would fail the next one, with the events
    // the read found kept in its record.
    let trailing: PageEvent[] = []
    const recorded = last.state.events.length
    const after = await stateNow().catch(() => null)
    context.signal.throwIfAborted()
    if (after !== null && after.events.length > recorded) {
      let cut: number
      try {
        cut = closeTrailingEnds(after.events, recorded)
      } catch (error) {
        const step = records.at(-1)
        if (!step) {
          throw error
        }
        Object.assign(step, {
          status: 'failed',
          reason: String(error),
          events: [...step.events, ...failedEvents(after.events, recorded)],
        })
        throw withStepRecords(error, records)
      }
      trailing = after.events.slice(recorded, cut)
    }
    const run: Run = {
      steps: records,
      text: last.state.text,
      selection: last.selection,
      events: [...last.state.events.slice(firstEvent), ...trailing],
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
 * every step. A `type` step needs the key map `thumbjar run` prepares into the out directory, `mapped`, and
 * with `keyMap` its `text` is checked against that map's keys: the preparation walks the whole keyboard
 * before the first test, so a character no page of it types has no key the run could still find.
 */
export function simulatorUnsupportedNote(
  options: ResolvedRunOptions,
  mapped: boolean,
  keyMap?: KeyMap,
): string | undefined {
  const keys = keyMap && {
    types: (character: string) =>
      iosSpaceTypes(character, options.keyboard) ||
      hasCharacter(keyMap.pages, character),
  }
  return cannotDriveNote('The iOS keyboard', options.steps, (step) => {
    if (
      step.type === 'page' ||
      step.type === 'enter' ||
      step.type === 'backspace' ||
      step.type === 'tapCaret' ||
      step.type === 'tap' ||
      step.type === 'doubleTap' ||
      step.type === 'tapPage' ||
      step.type === 'longPress'
    ) {
      return undefined
    }
    return step.type === 'type'
      ? !mapped
        ? 'iOS simulator types `text` through the key map `thumbjar run` prepares, and this run has none'
        : // The same rules as Android for which text a keyboard can type, with every character mapped.
          unsupportedReason(step, options.keyboard, true, keys)
      : step.commit === 'none'
        ? 'iOS simulator does not support uncommitted composition'
        : composes(options.keyboard) && step.letters === ''
          ? 'iOS simulator: Japanese words need letters'
          : !composes(options.keyboard) && typeof step.commit === 'object'
            ? 'iOS backend does not pick English candidates'
            : undefined
  })
}
