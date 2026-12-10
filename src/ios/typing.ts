import {dirname, join, relative} from 'node:path'
import {remote} from 'webdriverio'
import {PageExceptionError} from '../device/cdp.ts'
import {openedPageUrl} from '../device/page-url.ts'
import {pyRepr, recordArtifact, sleep, writeArtifact} from '../device/util.ts'
import {claimArtifactName, type DeviceTest} from '../driver.ts'
import {
  FIELD_BOUNDARY,
  NOT_CONNECTED,
  failedStepRecords,
  graphemeSelection,
  withStepRecords,
  type StepTaps,
} from '../gboard/typing.ts'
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
import {iosDiagnostics} from './diagnose.ts'
import {focusField, readyField} from './field.ts'
import {firstTapArm, sendFirstTap, takeTipAway} from './first-tap.ts'
import {KEYBOARD_TIP_BUTTON, SAFARI_TIP_BUTTON} from './tips.ts'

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

/** The native text view of Safari's web view, which the fallback click taps when the web click brought no keyboard. */
const TEXT_VIEW = '(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]'

/** How long the field's tap gets to bring the keyboard up, before the fallback click and after it. */
const KEYBOARD_MS = 15_000

/** How long the trace lets the page settle after a tap before the checkpoint that reads it. */
const DIAGNOSE_SETTLE_MS = 1000

/** How far apart the trace's checkpoints are while it waits for the keyboard. */
const DIAGNOSE_CHECKPOINT_MS = 3000

/**
 * Drive `options` in Mobile Safari through Appium. `onPageException` hears a step's page exception as
 * soon as the step fails, before the failure's diagnostics and the session's cleanup, which a later abort
 * can interrupt.
 */
export async function runOnSimulator(
  context: Pick<DeviceTest, 'signal' | 'task'>,
  options: ResolvedRunOptions,
  onTaps?: (taps: StepTaps[], records: StepRecord[]) => void,
  onPageException?: (error: PageExceptionError) => void,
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
  // Scratch first-tap arm, today's web click unless THUMBJAR_IOS_TAP picks another. See `./first-tap.ts`.
  // Read before the session opens, so a name that is no arm says so rather than measuring the default
  // under it.
  const arm = firstTapArm()
  // Scratch first-tap diagnostics, off unless THUMBJAR_IOS_DIAG=1. See `./diagnose.ts`.
  const diagnose = iosDiagnostics({
    out: options.out,
    // The call's artifact directory under `out`, `<project>/<test>/<n>`, which names this call and no
    // other: `artifact` repeats the test's slug as the files' own basename, which a name here need not.
    call: relative(options.out, dirname(artifact)),
    web,
    native,
    textView: TEXT_VIEW,
  })
  /**
   * Wait for the keyboard, exactly as the driver does: the same `waitForExist`, the same
   * {@link KEYBOARD_MS}, and the same error when it runs out, so a traced run fails for the same reason
   * and with the same words as an untraced one.
   *
   * While the trace is on, a second loop runs beside that wait and takes a checkpoint every
   * {@link DIAGNOSE_CHECKPOINT_MS}, so a wait that runs out leaves the screen and the page at each stage
   * of it rather than one reading after the failure. It only reads, and it stops as soon as the wait
   * settles. A checkpoint's own commands can outlast an interval, so the next one is counted from the time
   * it ended and the reads never queue up on each other.
   */
  async function waitForKeyboard(
    keyboard: ReturnType<typeof browser.$>,
    phase: string,
  ) {
    const waiting = Promise.resolve(
      keyboard.waitForExist({timeout: KEYBOARD_MS}),
    )
    if (!diagnose.on) {
      await waiting
      return
    }
    const startedAt = Date.now()
    let settled = false
    const stop = () => {
      settled = true
    }
    // Chained before any await below, so a wait that fails at once is never an unhandled rejection.
    const outcome = waiting.then(stop, stop)
    while (!settled) {
      await Promise.race([
        outcome,
        pause(
          Math.max(
            0,
            DIAGNOSE_CHECKPOINT_MS -
              ((Date.now() - startedAt) % DIAGNOSE_CHECKPOINT_MS),
          ),
        ),
      ])
      if (settled) {
        break
      }
      await diagnose.checkpoint(
        `${phase}-wait-${Math.round((Date.now() - startedAt) / 1000)}s`,
      )
    }
    const waitedMs = Date.now() - startedAt
    try {
      await waiting
    } catch (error) {
      diagnose.mark('keyboard-missing', {phase, waitedMs, ...diagnose.since()})
      throw error
    }
    diagnose.mark('keyboard-up', {phase, waitedMs, ...diagnose.since()})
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
  async function tap(name: string) {
    await native()
    const key = browser.$(
      `-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND name ==[c] ${JSON.stringify(name)}`,
    )
    await key.waitForExist({timeout: 5000})
    activeKeys?.push(name)
    await key.click()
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
   * has recorded no event past `events`. A page that is not connected cannot say, and is no reason to
   * blame the keys.
   *
   * Reading the page switches to the webview, where a query for a key, a candidate or a tip searches the
   * page and finds nothing, so this leaves the session native again. Every caller is on a native path.
   */
  async function sawNoInput(text: string | null, events: number) {
    const now = await stateNow().catch(() => null)
    await native()
    return now !== null && now.text === text && now.events.length === events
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
  try {
    browser = await remote({
      hostname: '127.0.0.1',
      port: 4723,
      logLevel: 'warn',
      connectionRetryTimeout: SESSION_START_MS,
      // No transport retries. A second `POST /session` would abandon a WebDriverAgent launch still in
      // progress and ask for another session on the same simulator, which fails while the first one holds
      // WebDriverAgent; a re-sent tap request would type its key twice.
      connectionRetryCount: 0,
      capabilities: safariCapabilities(),
    })
    diagnose.attach(browser)
    diagnose.stamp('session-open')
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
    if (diagnose.on) {
      // Safari's pid as Appium sees it, the earliest the trace can read it: the device log names the
      // same process, so a log entry can be told to be this Safari's.
      await native()
      diagnose.mark('active-app', {
        info: await Promise.resolve(
          browser.execute('mobile: activeAppInfo'),
        ).catch((error: unknown) => ({error: String(error)})),
      })
      diagnose.stamp('safari-seen')
    }
    await web()
    diagnose.mark('url-sent', {url: openedPageUrl(options.url)})
    await browser.url(openedPageUrl(options.url))
    diagnose.stamp('page-loaded')
    await diagnose.installPageTrace()
    let field: WebdriverIO.Element | null = null
    await browser.waitUntil(
      async () => (field = await browser.execute(readyField)) !== null,
      {timeout: 20_000, timeoutMsg: NOT_CONNECTED},
    )
    if (field === null) {
      throw new Error(NOT_CONNECTED)
    }
    // Scratch `no-tip` arm, not for merge: Safari's tip off the screen before the tap, and no other
    // difference from `actions`. Before the checkpoint below, so that checkpoint reads the screen the
    // tap actually lands on and says in its own `covers` whether a TipView is still on it.
    if (arm === 'no-tip') {
      diagnose.mark('tip-taken-away', {
        ...(await takeTipAway({browser, native, signal: context.signal})),
      })
    }
    if (diagnose.on) {
      // The page mounts its field after the load, so the listeners go on it now rather than on the load's
      // field, which may be another element or none.
      await diagnose.installPageTrace()
      // The checkpoint reads the native hierarchy, so the session goes back to the page for the click.
      await diagnose.checkpoint('before-web-click')
      await web()
    }
    diagnose.mark('first-tap', {arm, ...diagnose.since()})
    // Still named `web` and `web-click` in the trace whichever arm sent it, so one reader reads every
    // leg: it is the tap that stands where today's web click stands, and the arm is on the mark above.
    await diagnose.tap('web', () =>
      sendFirstTap({arm, browser, field: field!, native, textView: TEXT_VIEW}),
    )
    await diagnose.markPageEvents('web-click')
    if (diagnose.on) {
      await pause(DIAGNOSE_SETTLE_MS)
      await diagnose.checkpoint('after-web-click')
    }
    await native()
    const keyboard = browser.$('//XCUIElementTypeKeyboard')
    try {
      await waitForKeyboard(keyboard, 'web')
    } catch {
      await diagnose.tap('native-textview', () => browser.$(TEXT_VIEW).click())
      await diagnose.markPageEvents('native-textview-click')
      await diagnose.checkpoint('after-native-textview-click')
      await waitForKeyboard(keyboard, 'native')
    }
    await diagnose.markPageEvents('keyboard-up')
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
      // The last read of the page's events, so a session that failed before its first step still leaves
      // the cancel signature behind. It must not take the capture below down with it.
      await diagnose.markPageEvents('session-end').catch(() => {})
      diagnose.mark('session-end', diagnose.since())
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

export function simulatorUnsupportedNote(
  options: ResolvedRunOptions,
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
      ? 'iOS simulator does not support type steps'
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
