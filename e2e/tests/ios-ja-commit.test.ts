// Scratch probe for the iOS ladder's rung 4 (not for merge): which mechanism closes a half-typed
// Japanese (Romaji) composition on the CI runtime, and whether an open composition is visible from the
// page alone.
//
// What is already proven. Return never reads 確定 on CI iOS 26.2 (run 48364734967), so the label is
// neither the signal nor the commit. The earlier comparison (run 48383216093) gave one clean data point,
// tapping Return while it read 改行 committed か, and was otherwise contaminated: each attempt's closing
// "a" was itself an open composition that leaked into the next attempt.
//
// So every attempt here starts from a fresh page load, which gives a committed empty field and an empty
// event log, and the closing key is "1" on the numbers page, which cannot open a composition.
//
// One `test` per candidate, each with its own Appium session and four attempts, because one test of all
// 24 attempts would not fit inside `IOS_TEST_TIMEOUT_SECONDS` on a runner that still has to build
// WebDriverAgent. Every test passes whatever the keyboard does; the results go to
// `out/commit-candidates.json` and `probe/summarise-commit.mjs` prints them.
//
// The "1" is on the numbers page, so reaching it costs a `more` tap, which is itself candidate C's first
// half. That tap could close the composition for every candidate alike, so "field reads か1" on its own
// cannot tell a candidate that worked from the page switch that followed it. Each attempt therefore
// reads the page at four points — after "ka", after the candidate, after the page switch, after the "1" —
// and `closedByCandidate`, read before the page switch, is the one that answers rung 4's question.
// `pass` is the scope's end-to-end check and is reported beside it.
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {inject, test, type TestContext} from 'vitest'
import {remote} from 'webdriverio'
import {
  openedPageUrl,
  pagePort,
  pageUrl,
  purposePageUrl,
} from '../../src/device/page-url.ts'
import {SESSION_START_MS} from '../../src/ios/budget.ts'
import {
  keyboardSettings,
  safariCapabilities,
} from '../../src/ios/capabilities.ts'
import {focusField, readyField} from '../../src/ios/field.ts'
import {
  iosKeyboardGrid,
  iosLayout,
  selectIosLayout,
  type IosKeyboardSession,
} from '../../src/ios/key-map.ts'
import {KEYBOARD_TIP_BUTTON, SAFARI_TIP_BUTTON} from '../../src/ios/tips.ts'
import {keyboardsFor} from '../../src/run/ios/keyboards.ts'
import type {PageEvent} from '../../src/steps.ts'

type Browser = Awaited<ReturnType<typeof remote>>

/** The page's serialized state, or `null` while the page is not connected, as `src/ios/typing.ts` reads it. */
const STATE =
  'return window.__thumbjar === undefined ? null : JSON.stringify(window.__thumbjar.state())'

/** Blur whatever has focus, candidate D's first half. */
const BLUR = 'document.activeElement?.blur?.()'

/**
 * How long a tap gets before the page is read, the `SETTLE_MS` of `src/ios/typing.ts`. This is how long a
 * measurement waits before it records, not a retry: a reading taken too early would say the keyboard did
 * nothing when it had not finished doing it.
 */
const SETTLE_MS = 1500

/** How long the page gets to connect after a load, and how often that is read. */
const CONNECT_MS = 20_000
const CONNECT_POLL_MS = 250

/** The keys of the Romaji letters page that neither type nor move between the layout's pages. */
const NOT_A_SPACE = new Set([
  'delete',
  'Return',
  '次のキーボード',
  'Next keyboard',
  'dictation',
  '絵文字',
  'Emoji',
])

/** One recorded input event, as much of it as tells a composition apart from plain typing. */
type EventSummary = {
  type: string
  data?: unknown
  inputType?: unknown
  isComposing?: unknown
}

/** What the page said at one point of an attempt, and what it recorded since the point before it. */
type Reading = {
  /** The field's text. */
  text: string | null
  /** The composition the whole event log leaves open, and how many started and ended in it. */
  composition: {open: boolean; starts: number; ends: number}
  /** The events recorded since the previous reading. */
  events: EventSummary[]
}

type AttemptResult = {
  candidate: string
  attempt: number
  /** Return's label when the composition was open, which run 48364734967 found is always 改行 here. */
  returnLabel?: string | null
  /** The page right after "ka": rung 4's question of whether an open composition is visible from it. */
  afterKa?: Reading
  /** Whether "ka" left the field reading か with a composition open, so the attempt measured anything. */
  opened?: boolean
  /** The page right after the candidate, before the page switch that the closing "1" needs. */
  afterCandidate?: Reading
  /** Whether the candidate alone closed the composition. The answer rung 4 needs. */
  closedByCandidate?: boolean
  /** The keyboard the candidate left on screen, and whether the probe had to put Romaji back. */
  layoutAfterCandidate?: string | null
  restoredRomaji?: boolean
  /** The page after the `more` tap that reaches the numbers page. */
  afterPageSwitch?: Reading
  /** The page after the closing "1". */
  afterOne?: Reading
  /** The scope's check: the field reads exactly か1 and a composition ended before the "1". */
  pass?: boolean
  error?: string
  elapsedMs: number
}

/** A mechanism that might close an open composition. */
type Candidate = {
  key: string
  name: string
  apply: (keyboard: Keyboard) => Promise<void>
}

/** What a candidate may do to the keyboard and the page. */
type Keyboard = {
  tapKey: (name: string) => Promise<void>
  tapSpace: () => Promise<void>
  tapMore: () => Promise<void>
  toLayout: (layout: 'romaji' | 'english') => Promise<void>
  blurAndRefocus: () => Promise<void>
  /** Wait {@link SETTLE_MS} between a candidate's own two taps, stopping at once when the test aborts. */
  settle: () => Promise<void>
}

const CANDIDATES: Candidate[] = [
  {
    key: 'A',
    name: 'A: tap Return, whatever its label',
    apply: (keyboard) => keyboard.tapKey('Return'),
  },
  {
    key: 'B',
    name: "B: tap space then Return, main's current compose path",
    apply: async (keyboard) => {
      await keyboard.tapSpace()
      await keyboard.settle()
      await keyboard.tapKey('Return')
    },
  },
  {
    key: 'C',
    name: 'C: switch page, 数字 then 文字 back',
    apply: async (keyboard) => {
      await keyboard.tapMore()
      await keyboard.settle()
      await keyboard.tapMore()
    },
  },
  {
    key: 'D',
    name: 'D: blur the field from the page and refocus it',
    apply: (keyboard) => keyboard.blurAndRefocus(),
  },
  {
    key: 'E',
    name: 'E: globe to English and back to Romaji',
    apply: async (keyboard) => {
      await keyboard.toLayout('english')
      await keyboard.toLayout('romaji')
    },
  },
  {
    key: 'F',
    name: 'F: baseline, do nothing',
    apply: () => Promise.resolve(),
  },
]

/** How many attempts each candidate gets. */
const ATTEMPTS = 4

/** Every attempt this file has run, written out after each test so a later timeout loses none of them. */
const results: AttemptResult[] = []

for (const candidate of CANDIDATES) {
  test(`Candidate ${candidate.name}`, async (context) => {
    try {
      await runCandidate(context, candidate)
    } catch (error) {
      // A session that never opened, or one lost mid-candidate: recorded as the candidate's own outcome,
      // since the test's job is to report what happened, not to pass or fail on it.
      results.push({
        candidate: candidate.name,
        attempt: 0,
        error: String(error),
        elapsedMs: 0,
      })
    }
    writeFileSync(
      join(inject('thumbjarOutDir') ?? 'out', 'commit-candidates.json'),
      `${JSON.stringify(results, null, 2)}\n`,
    )
  })
}

/** Open one session and run `candidate`'s attempts in it, each from a page load of its own. */
async function runCandidate(
  context: TestContext,
  candidate: Candidate,
): Promise<void> {
  const config = inject('thumbjar')!
  const base = pageUrl(config.page, pagePort())
  // The globe moves through the enabled keyboards, and iOS adds the emoji one to every list of its own.
  const enabled = keyboardsFor(config.keyboard).length + 1
  const browser = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    logLevel: 'warn',
    connectionRetryTimeout: SESSION_START_MS,
    connectionRetryCount: 0,
    capabilities: safariCapabilities(),
  })
  try {
    await browser.updateSettings(keyboardSettings)
    const contexts = (await browser.getContexts()) as Array<
      string | {id: string}
    >
    const webId =
      contexts
        .map((entry) => (typeof entry === 'string' ? entry : entry.id))
        .find((id) => id.startsWith('WEBVIEW')) ?? ''
    const web = () => browser.switchContext(webId)
    const native = () => browser.switchContext('NATIVE_APP')
    const session = keyboardSession(browser, native, () =>
      readState(browser, web),
    )
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const started = Date.now()
      const result: AttemptResult = {
        candidate: candidate.name,
        attempt,
        elapsedMs: 0,
      }
      try {
        await runAttempt({
          browser,
          web,
          native,
          session,
          context,
          candidate,
          enabled,
          url: openedPageUrl(
            purposePageUrl(base, `rung4-${candidate.key}-${attempt}`),
          ),
          result,
        })
      } catch (error) {
        result.error = String(error)
      }
      result.elapsedMs = Date.now() - started
      results.push(result)
    }
  } finally {
    await browser.deleteSession().catch(() => {})
  }
}

/** One attempt: a fresh page, "ka", the candidate, the page switch and the closing "1". */
async function runAttempt(options: {
  browser: Browser
  web: () => Promise<unknown>
  native: () => Promise<unknown>
  session: IosKeyboardSession
  context: TestContext
  candidate: Candidate
  enabled: number
  url: string
  result: AttemptResult
}): Promise<void> {
  const {
    browser,
    web,
    native,
    session,
    context,
    candidate,
    enabled,
    url,
    result,
  } = options
  const read = reader(browser, web)
  const tapKey = async (name: string) => {
    await native()
    const key = browser.$(
      `-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND name ==[c] ${JSON.stringify(name)}`,
    )
    await key.waitForExist({timeout: 5000})
    await key.click()
  }
  const focus = async () => {
    await web()
    await browser.$(await connectedField(browser, web, context)).click()
    await native()
    const keys = browser.$('//XCUIElementTypeKeyboard')
    try {
      await keys.waitForExist({timeout: 15_000})
    } catch {
      // The same fallback `src/ios/typing.ts` makes: a first tap that did not bring the keyboard up is
      // tried once more against the web view's own text view. This is not a retry of a measurement; no
      // attempt has typed anything yet.
      await browser
        .$('(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]')
        .click()
      await keys.waitForExist({timeout: 15_000})
    }
    await dismissTips(browser, native)
    await web()
    await browser.execute(focusField)
  }
  const keyboard: Keyboard = {
    tapKey,
    tapSpace: async () => {
      const key = spaceKey(iosKeyboardGrid(await session.source()))
      if (key === undefined) {
        throw new Error(
          'the Romaji keyboard shows no single key between `more` and `Return`, so the probe cannot tap space',
        )
      }
      await session.tapAt(...key.center)
    },
    tapMore: () => tapKey('more'),
    toLayout: (layout) => selectIosLayout(session, layout, enabled),
    blurAndRefocus: async () => {
      await web()
      await browser.execute(BLUR)
      await delayMs(SETTLE_MS, context)
      await focus()
    },
    settle: () => delayMs(SETTLE_MS, context),
  }

  // A page of its own, so the field starts committed and empty and the event log starts at nothing.
  await web()
  await browser.url(url)
  await focus()
  await selectIosLayout(session, 'romaji', enabled)

  // "ka", which opens a composition reading か.
  await tapKey('k')
  await tapKey('a')
  await delayMs(SETTLE_MS, context)
  result.returnLabel =
    iosKeyboardGrid(await session.source()).find(({id}) => id === 'Return')
      ?.label ?? null
  const afterKa = await read(0)
  result.afterKa = afterKa.reading
  result.opened =
    afterKa.reading.text === 'か' && afterKa.reading.composition.open

  await candidate.apply(keyboard)
  await delayMs(SETTLE_MS, context)
  const afterCandidate = await read(afterKa.count)
  result.afterCandidate = afterCandidate.reading
  result.closedByCandidate =
    result.opened === true && !afterCandidate.reading.composition.open

  // The closing "1" is on the numbers page, which a `more` tap reaches from the letters. A candidate that
  // left another keyboard on screen gets Romaji back first, and the attempt records that it needed it.
  const grid = iosKeyboardGrid(await session.source())
  result.layoutAfterCandidate = iosLayout(grid) ?? null
  result.restoredRomaji = result.layoutAfterCandidate !== 'romaji'
  if (result.restoredRomaji) {
    await selectIosLayout(session, 'romaji', enabled)
  }
  // `more` reads 数字 on the letters page and 文字 on the number and symbol pages, so it says which one
  // is up without a tap: only a letters page needs the switch.
  const more = iosKeyboardGrid(await session.source()).find(
    ({id}) => id === 'more',
  )
  if (more?.label === '数字') {
    await keyboard.tapMore()
    await delayMs(SETTLE_MS, context)
  }
  const afterPageSwitch = await read(afterCandidate.count)
  result.afterPageSwitch = afterPageSwitch.reading

  await tapKey('1')
  await delayMs(SETTLE_MS, context)
  const afterOne = await read(afterPageSwitch.count)
  result.afterOne = afterOne.reading
  result.pass =
    afterOne.reading.text === 'か1' &&
    !afterPageSwitch.reading.composition.open &&
    afterPageSwitch.reading.composition.ends > 0
}

/** Reads the page's state, slicing each reading's events off the ones the reading before it had seen. */
function reader(browser: Browser, web: () => Promise<unknown>) {
  return async (seen: number): Promise<{reading: Reading; count: number}> => {
    const state = await readState(browser, web)
    return {
      reading: {
        text: state.text,
        composition: compositionState(state.events),
        events: state.events.slice(seen).map(summarise),
      },
      count: state.events.length,
    }
  }
}

async function readState(
  browser: Browser,
  web: () => Promise<unknown>,
): Promise<{text: string | null; events: PageEvent[]}> {
  await web()
  const serialized: unknown = await browser.execute(STATE)
  if (typeof serialized !== 'string') {
    throw new Error('the page is not connected, so it has no state to read')
  }
  return JSON.parse(serialized)
}

/** The field the page connected, once it has connected one after the load. */
async function connectedField(
  browser: Browser,
  web: () => Promise<unknown>,
  context: TestContext,
): Promise<WebdriverIO.Element> {
  const deadline = Date.now() + CONNECT_MS
  for (;;) {
    await web()
    const field = (await browser.execute(
      readyField,
    )) as WebdriverIO.Element | null
    if (field !== null) {
      return field
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `the page did not connect a field within ${CONNECT_MS} ms of the load`,
      )
    }
    await delayMs(CONNECT_POLL_MS, context)
  }
}

/**
 * Close the one-time tips iOS and Safari put over the keyboard, as `src/ios/typing.ts` does: they swallow
 * every tap that follows, and the key is still found and clicked and types nothing.
 */
async function dismissTips(
  browser: Browser,
  native: () => Promise<unknown>,
): Promise<void> {
  await native()
  for (const selector of [KEYBOARD_TIP_BUTTON, SAFARI_TIP_BUTTON]) {
    const button = browser.$(selector)
    if (await button.isExisting()) {
      await button.click()
    }
  }
}

/** The keyboard's native source and its taps at screen points, for `src/ios/key-map.ts`'s layout switch. */
function keyboardSession(
  browser: Browser,
  native: () => Promise<unknown>,
  state: () => Promise<{text: string | null}>,
): IosKeyboardSession {
  return {
    async source() {
      await native()
      return (await browser.execute('mobile: source', {
        format: 'xml',
        excludedAttributes: 'visible,accessible,index,traits,enabled',
      })) as string
    },
    async tapAt(x, y) {
      await native()
      await browser.execute('mobile: tap', {x, y})
    },
    fieldValue: async () => (await state()).text ?? '',
    // Only `iosKeyboardWalk` clears, and the probe never walks: every attempt loads the page again instead.
    clearField: () =>
      Promise.reject(new Error('the probe never clears the field')),
  }
}

/** The single key between `more` and `Return`, which is the space key on every iOS letters page. */
function spaceKey(grid: ReturnType<typeof iosKeyboardGrid>) {
  const more = grid.findIndex(({id}) => id === 'more')
  const ret = grid.findIndex(({id}) => id === 'Return')
  if (more < 0 || ret < more) {
    return undefined
  }
  const between = grid
    .slice(more + 1, ret)
    .filter(({id}) => !NOT_A_SPACE.has(id))
  return between.length === 1 ? between[0] : undefined
}

/** What the whole event log says about compositions: how many started and ended, and whether one is open. */
function compositionState(events: PageEvent[]): Reading['composition'] {
  let open = false
  let starts = 0
  let ends = 0
  for (const event of events) {
    if (event.type === 'compositionstart') {
      open = true
      starts += 1
    } else if (event.type === 'compositionend') {
      open = false
      ends += 1
    }
  }
  return {open, starts, ends}
}

function summarise(event: PageEvent): EventSummary {
  return {
    type: event.type,
    ...(event.data === undefined ? {} : {data: event.data}),
    ...(event.inputType === undefined ? {} : {inputType: event.inputType}),
    ...(event.isComposing === undefined
      ? {}
      : {isComposing: event.isComposing}),
  }
}

/** Wait `milliseconds`, stopping at once when the test aborts. */
function delayMs(milliseconds: number, context: TestContext): Promise<void> {
  return delay(milliseconds, undefined, {signal: context.signal})
}
