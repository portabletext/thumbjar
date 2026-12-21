// A fake iOS simulator the real driver runs on: the WebdriverIO session `remote` opens, the simulated
// keyboard behind `mobile: source` and `mobile: tap`, and the page's `window` against which a page action's
// script runs. Moved out of `typing.test.ts` so the driver's own tests and the inner suites that run the
// Vitest adapter against a simulator share one device. Import it before anything that opens a session: its
// mocks apply to the modules loaded after it. Each test resets the device.

import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, vi} from 'vitest'
import {sleep} from '../../device/util.ts'
import {slug} from '../../driver.ts'
import {iosKeyboardGrid, iosKeyboardWalk} from '../../ios/key-map.ts'
import {simulator, xml, type Page} from '../../ios/simulator.test-support.ts'
import {walkKeyboard, type KeyMap} from '../../key-map.ts'
import type {Json, PageEvent} from '../../steps.ts'

const device = vi.hoisted(() => ({
  remote: vi.fn(),
  candidate: vi.fn(),
  events: [] as PageEvent[],
  text: '',
  taps: [] as string[],
  dropped: false,
  /** The events the page records when the keyboard's Return key is tapped. */
  returnEvents: [] as PageEvent[],
  /** The text that the keyboard's Return key adds to the field, apart from the events it records. */
  returnText: '\n',
  /** WebDriverAgent's settings, as `getSettings` reports them. */
  settings: {} as Record<string, unknown>,
  /** Whether `updateSettings` changes `settings`, as WebDriverAgent does. */
  appliesSettings: true,
  /** The session's calls that come before typing, in order. */
  calls: [] as string[],
  /** What `getOrientation` answers: WebDriver's `PORTRAIT` unless a test sets another value. */
  orientation: 'PORTRAIT' as unknown,
  /** The error `getOrientation` throws instead of answering, when set. */
  orientationError: undefined as Error | undefined,
  /** Replaces the Return key's default events and text when set. */
  onReturn: undefined as (() => void) | undefined,
  /** The events the page records when the keyboard's Delete key is tapped. */
  deleteEvents: [] as PageEvent[],
  /** Replaces the Delete key's default effect and events when set. */
  onDelete: undefined as (() => void) | undefined,
  /** Replaces the default effect and events of a tap on any other key when set. */
  onKey: undefined as ((name: string) => void) | undefined,
  /** Receives what a positional tap typed, in place of the default field text and events, when set. */
  onTyped: undefined as ((text: string) => void) | undefined,
  keyboard: 'ja-JP',
  spaceName: 'space',
  /** The name the simulator's language gives the globe key, the only one its keyboard answers to. */
  globe: 'Next keyboard',
  /** The keyboard on screen, which a globe tap flips. Defaults to the one `keyboard` asks for. */
  layout: undefined as 'en' | 'ja' | undefined,
  /**
   * Whether a globe tap opens iOS's one-time keyboard-switch sheet, as it does on a simulator nobody has
   * used yet. The sheet covers the keyboard: a key is still found and clicked, and types nothing.
   */
  tipOnGlobe: false,
  /** Whether that sheet is up. */
  keyboardTip: false,
  /** Whether Safari's one-time tip popover is up. */
  safariTip: false,
  /**
   * Whether a tap on the page's field brings the keyboard up. When false, only the driver's fallback tap
   * on the web view's text view does, as on a simulator whose first tap goes somewhere else.
   */
  fieldTapShowsKeyboard: true,
  /** Whether the fallback tap on the web view's text view brings the keyboard up. */
  textViewTapShowsKeyboard: true,
  /** Whether the keyboard is on screen, which a `//XCUIElementTypeKeyboard` query answers. */
  keyboardUp: false,
  /** Whether the page reports no selection, as it does for a caret it cannot map into the field. */
  noSelection: false,
  /** Each tip the driver dismissed, in order, with the number of taps it had sent by then. */
  dismissed: [] as Array<{tip: 'safari' | 'keyboard'; afterTaps: number}>,
  /**
   * The context the session is in, which `switchContext` sets. A query for a native element sees the
   * simulator's screen only in `NATIVE_APP`: from a webview context it reaches into the page, where no
   * key, candidate or tip exists, and finds nothing.
   */
  context: 'NATIVE_APP',
  saveScreenshot: vi.fn(),
  /** The page's `window`, against which the driver's functions run. */
  window: {} as Record<string, unknown>,
  /** Called after each read of the page's state answered, where the page records what landed since it. */
  onRead: undefined as (() => void) | undefined,
  /** When each poll of a page action's outcome ran, by `Date.now()`. */
  outcomePolls: [] as number[],
  onOutcomePoll: undefined as (() => void) | undefined,
  deleteSession: vi.fn(),
  /** The out directory global setup provides, a new one for each test. */
  out: '',
  /** The keyboard's page when the session opens, the letters of `keyboard` when unset. */
  start: undefined as Page | undefined,
  /** The keyboards the globe moves through. */
  cycle: [] as Page[],
  /** The simulated keyboard behind `mobile: source` and `mobile: tap`, made when the session first reads it. */
  keys: undefined as ReturnType<typeof simulator> | undefined,
  /** How the simulated keyboard is made, besides its start page and cycle. */
  options: {} as Parameters<typeof simulator>[1],
  /** The map the global setup provides. */
  keyMap: undefined as KeyMap | undefined,
  /** Counts the session reads, so each gets an id of its own. */
  session: 1,
  /** The simulator the session names, which the call opens on. */
  udid: undefined as string | undefined,
  iosVersion: undefined as string | undefined,
  wdaPath: undefined as string | undefined,
  /** Where the Appium the session names listens. */
  appiumUrl: undefined as string | undefined,
  /**
   * What the page answers for its caret, `READ_CARET`, and the native hierarchy the caret tap maps it through.
   * A read of the caret with no answer set fails, so a test that taps the caret says what the page holds.
   */
  caret: undefined as unknown,
  caretSource: '',
  /** The bridge's count of trusted touch ends in the field, which a tap away from the keyboard can raise. */
  touchEnds: 0,
  /** Called with each tap at a screen point that is not on the keyboard, where the page sees it. */
  onScreenTap: undefined as
    | ((point: {x: number; y: number}) => void)
    | undefined,
  /**
   * What the page answers for a grapheme it is asked to read, with the bridge's counts of touches, which a test
   * moves as the page would.
   */
  glyph: undefined as unknown,
  touches: {ends: 0, cancels: 0, settled: 0},
  onDoubleTap: undefined as ((point: unknown) => void) | undefined,
  /** The selection the boundaries report after a touch on a grapheme, as Safari's would, else a caret at the end. */
  glyphSelection: undefined as {anchor: number; focus: number} | undefined,
  pageArrival: false,
  pageSources: 0,
  /** Called with each `mobile: touchAndHold`: its point and how many seconds it held. */
  onScreenHold: undefined as
    | ((hold: {x: number; y: number; duration: number}) => void)
    | undefined,
}))

// The simulator `thumbjar run` prepared, as `openJar` reads it. Built when the call reads it, so a test
// that sets the keyboard or the key map after `beforeEach` types on the one it named.
vi.mock('../../session.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../session.ts')>()),
  readSession: () => ({
    version: 2,
    // A new id per read, so the key map the fixture holds is read for every call rather than cached
    // across tests that each name their own.
    id: String(device.session++),
    device: 'ios',
    form: 'phone',
    keyboard: device.keyboard,
    pageUrl: 'http://localhost:8765/editor.html',
    out: device.out,
    keyMapFile: device.out,
    ...(device.udid === undefined ? {} : {udid: device.udid}),
    ...(device.iosVersion === undefined ? {} : {iosVersion: device.iosVersion}),
    ...(device.wdaPath === undefined ? {} : {wdaPath: device.wdaPath}),
    ...(device.appiumUrl === undefined ? {} : {appiumUrl: device.appiumUrl}),
  }),
}))

// The map the preparation walked, which the session names. The fixture holds it in memory rather than on
// disk, so the read of that one path answers it and every other path reads the real file.
vi.mock('../../key-map.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../key-map.ts')>()
  return {
    ...original,
    readKeyMap: (file: string) =>
      file === device.out ? device.keyMap : original.readKeyMap(file),
  }
})

vi.mock('../../ios/keys.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../ios/keys.ts')>()),
  enabledKeyboards: () => Math.max(device.cycle.length, 1),
}))

vi.mock('../../device/util.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../device/util.ts')>()),
  sleep: vi.fn(),
}))

vi.mock('webdriverio', () => ({remote: device.remote}))

/** The globe key's names, one per simulator language. */
const GLOBE_NAMES = new Set(['Next keyboard', '次のキーボード'])

/** The keyboard the driver waits for after a tap on the field. */
const KEYBOARD = '//XCUIElementTypeKeyboard'

/** The web view's own text view, which the driver taps when the keyboard did not come up. */
const WEB_TEXT_VIEW = '(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]'

/** The names a selector accepts, in the order its predicate lists them, empty when it names no key. */
function keyNames(selector: unknown): string[] {
  if (typeof selector !== 'string') {
    return []
  }
  return [...selector.matchAll(/name ==(?:\[c\])? ("(?:[^"\\]|\\.)*")/g)].map(
    ([, json]) => JSON.parse(json!) as string,
  )
}

/** The letters page the session starts on, its space key renamed to the test's `device.spaceName`. */
function letterKeyboard() {
  const page =
    device.start ??
    (device.keyboard === 'ja-JP' ? 'romaji-letters' : 'english-letters')
  return xml[page].replace(
    /name="(?:space| |空白)"/,
    `name="${device.spaceName}"`,
  )
}

/**
 * The key the live letters keyboard has among the `selector`'s names, `undefined` when it has none. Besides
 * its letters it has the globe, under the name its language gives it, and the candidate cells.
 */
function keyOnKeyboard(selector: unknown): string | undefined {
  const names = keyNames(selector)
  if (
    typeof selector === 'string' &&
    selector.includes('XCUIElementTypeCell')
  ) {
    return names[0]
  }
  const grid = iosKeyboardGrid(letterKeyboard())
  return names.find(
    (name) =>
      name === device.globe ||
      grid.some(({id}) => id.toLowerCase() === name.toLowerCase()),
  )
}

/**
 * Whether a query for `selector` can see the simulator's screen. A selector string names an element of
 * the native hierarchy, which the session reaches only from `NATIVE_APP`: from a webview context the same
 * query searches the page, where no key, candidate or tip exists, and finds nothing. An element the page
 * itself handed over is not a selector and is the webview's to click.
 */
function onScreen(selector: unknown): boolean {
  return typeof selector !== 'string' || device.context === 'NATIVE_APP'
}

/** What WebdriverIO throws when `command` runs on an element the query found nothing for. */
function notFound(command: string, selector: unknown): Error {
  return new Error(
    `Can't call ${command} on element with selector "${String(selector)}" because element wasn't found`,
  )
}

/**
 * The one-time tip whose dismiss button the `selector` names, `undefined` when it names no tip: Safari's
 * popover by the TipView it holds, iOS's keyboard tip by the keyboard window it fills.
 */
function tipOfSelector(selector: unknown): 'safari' | 'keyboard' | undefined {
  if (typeof selector !== 'string') {
    return undefined
  }
  return selector.includes('TipView')
    ? 'safari'
    : selector.includes('XCUIElementTypeKeyboard') &&
        selector.endsWith('XCUIElementTypeButton')
      ? 'keyboard'
      : undefined
}
beforeEach(() => {
  device.out = mkdtempSync(join(tmpdir(), 'thumbjar-ios-'))
  vi.stubEnv('THUMBJAR_SESSION', join(device.out, 'thumbjar-session.json'))
  // Writes the file, as WebDriver does.
  device.saveScreenshot.mockReset().mockImplementation((path: string) => {
    writeFileSync(path, 'png')
  })
  device.events = [{type: 'focus'}]
  device.text = ''
  device.taps = []
  device.candidate.mockReset().mockReturnValue(false)
  vi.mocked(sleep).mockClear()
  device.dropped = false
  device.returnEvents = [
    {type: 'beforeinput', inputType: 'insertParagraph'},
    {type: 'input', inputType: 'insertParagraph'},
  ]
  device.returnText = '\n'
  device.onReturn = undefined
  device.deleteEvents = [
    {type: 'beforeinput', inputType: 'deleteContentBackward'},
    {type: 'input', inputType: 'deleteContentBackward'},
  ]
  device.onDelete = undefined
  device.onKey = undefined
  device.onTyped = undefined
  device.noSelection = false
  device.keyboard = 'ja-JP'
  device.spaceName = 'space'
  // The session names no simulator and no Appium unless the test does, so a call goes to the defaults.
  device.udid = undefined
  device.iosVersion = undefined
  device.wdaPath = undefined
  device.appiumUrl = undefined
  device.caret = undefined
  device.caretSource = ''
  device.touchEnds = 0
  device.glyph = undefined
  device.touches = {ends: 0, cancels: 0, settled: 0}
  device.pageSources = 0
  device.pageArrival = false
  device.onDoubleTap = undefined
  device.glyphSelection = undefined
  device.onScreenHold = undefined
  device.onScreenTap = undefined
  device.globe = 'Next keyboard'
  device.layout = undefined
  device.tipOnGlobe = false
  device.keyboardTip = false
  device.safariTip = false
  device.fieldTapShowsKeyboard = true
  device.textViewTapShowsKeyboard = true
  device.keyboardUp = false
  device.dismissed = []
  device.context = 'NATIVE_APP'
  device.window = {__thumbjar: {state: () => ({}), field: () => ({})}}
  device.onRead = undefined
  device.outcomePolls = []
  device.onOutcomePoll = undefined
  device.deleteSession.mockReset()
  device.start = undefined
  device.cycle = []
  device.keys = undefined
  device.options = {}
  device.keyMap = undefined
  vi.stubGlobal('window', device.window)
  /**
   * Set while the last named tap was a letter. Until the next positional tap, source reads and taps resolve
   * against `letterKeyboard()` and ignore `device.keys`, which models only letters typed by name followed by
   * a positional tap such as the compose space commit.
   */
  let composingLetters = false
  const element = (selector: unknown) => ({
    waitForExist: ({timeout}: {timeout: number} = {timeout: 0}) => {
      if (
        !onScreen(selector) ||
        (selector === KEYBOARD && !device.keyboardUp) ||
        (keyNames(selector).length > 0 && keyOnKeyboard(selector) === undefined)
      ) {
        throw new Error(
          `element ("${String(selector)}") still not existing after ${timeout}ms`,
        )
      }
    },
    getAttribute: () => {
      if (!onScreen(selector)) {
        throw notFound('getAttribute', selector)
      }
      return (device.layout ?? (device.keyboard === 'ja-JP' ? 'ja' : 'en')) ===
        'ja'
        ? '削除'
        : 'Delete'
    },
    isExisting: () => {
      if (!onScreen(selector)) {
        return false
      }
      const tip = tipOfSelector(selector)
      return tip === undefined
        ? device.candidate()
        : tip === 'safari'
          ? device.safariTip
          : device.keyboardTip
    },
    click: () => {
      if (!onScreen(selector)) {
        throw notFound('click', selector)
      }
      device.calls.push('click')
      if (selector === WEB_TEXT_VIEW) {
        device.keyboardUp ||= device.textViewTapShowsKeyboard
        return
      }
      if (typeof selector !== 'string') {
        // The page handed the field over, so this is the session's first tap on it. Safari's tip floats
        // over the page, so it takes the tap and the keyboard stays down.
        device.keyboardUp ||= device.fieldTapShowsKeyboard && !device.safariTip
        return
      }
      const tip = tipOfSelector(selector)
      if (tip !== undefined) {
        device.dismissed.push({tip, afterTaps: device.taps.length})
        if (tip === 'safari') {
          device.safariTip = false
        } else {
          device.keyboardTip = false
        }
        return
      }
      const name = keyOnKeyboard(selector)
      if (name === undefined) {
        return
      }
      press(name)
    },
  })
  /** Records a named key tap, reporting the test's space name as the logical `space`. */
  function press(id: string) {
    const name = id === device.spaceName ? 'space' : id
    composingLetters = /^[a-z]$/.test(name)
    device.taps.push(name)
    if (GLOBE_NAMES.has(name)) {
      // Safari's popover floats over the page, so it swallows this tap as it does a key's.
      if (device.safariTip) {
        return
      }
      device.layout = device.layout === 'ja' ? 'en' : 'ja'
      if (device.tipOnGlobe) {
        device.tipOnGlobe = false
        device.keyboardTip = true
      }
      return
    }
    // A tip covers the keyboard: the key is still found and clicked, and the tap types nothing.
    if (device.keyboardTip || device.safariTip) {
      return
    }
    if (device.dropped && device.taps.length === 1) {
      return
    }
    if (name === 'Return') {
      if (device.onReturn) {
        device.onReturn()
        return
      }
      // A prevented `beforeinput` keeps Return's text out of the field, as in a browser.
      if (
        !device.returnEvents.some(
          (event) =>
            event.type === 'beforeinput' && event.defaultPrevented === true,
        )
      ) {
        device.text += device.returnText
      }
      device.events.push(...device.returnEvents)
      return
    }
    if (name === 'delete') {
      if (device.onDelete) {
        device.onDelete()
        return
      }
      // A prevented `beforeinput` keeps Delete from removing a character, as in a browser.
      if (
        !device.deleteEvents.some(
          (event) =>
            event.type === 'beforeinput' && event.defaultPrevented === true,
        )
      ) {
        device.text = [...device.text].slice(0, -1).join('')
      }
      device.events.push(...device.deleteEvents)
      return
    }
    if (device.onKey) {
      device.onKey(name)
      return
    }
    device.text += name
    device.events.push({type: name === '今日' ? 'compositionend' : 'input'})
  }
  /** Taps the key at `point`, throwing `No key at x, y` when none is there. */
  function tapPoint(point: {x: number; y: number}) {
    if (composingLetters) {
      const key = iosKeyboardGrid(letterKeyboard()).find(
        ({center}) => center[0] === point.x && center[1] === point.y,
      )
      if (!key) {
        throw new Error(`No key at ${point.x}, ${point.y}`)
      }
      press(key.id)
      return
    }
    return device.onScreenTap ? device.onScreenTap(point) : tapKeyboard(point)
  }
  device.settings = {keyboardAutocorrection: false, keyboardPrediction: false}
  device.appliesSettings = true
  device.calls = []
  device.orientation = 'PORTRAIT'
  device.orientationError = undefined
  // Each session opens on a keyboard of its own.
  device.remote.mockImplementation(() => {
    composingLetters = false
    // Appium relaunches Safari for each session, so the keyboard starts down.
    device.keyboardUp = false
    device.keys = undefined
    return Promise.resolve(session)
  })
  const session = {
    getOrientation: () => {
      device.calls.push('getOrientation')
      if (device.orientationError) {
        throw device.orientationError
      }
      return device.orientation
    },
    updateSettings: (settings: Record<string, unknown>) => {
      device.calls.push('updateSettings')
      if (device.appliesSettings) {
        Object.assign(device.settings, settings)
      }
    },
    getSettings: () => {
      device.calls.push('getSettings')
      return {...device.settings}
    },
    // The double tap's pointer actions, reported as the point they move to.
    performActions: (
      sequences: {actions: {type: string; x?: number; y?: number}[]}[],
    ) => {
      const move = sequences[0]?.actions.find(
        (action) => action.type === 'pointerMove',
      )
      device.onDoubleTap?.({x: move?.x, y: move?.y})
    },
    releaseActions: () => {},
    getContexts: () => ['WEBVIEW_1'],
    switchContext: (context: string) => {
      device.context = context
    },
    url: () => {
      device.calls.push('url')
    },
    // A function and a page action's script run against the stubbed page `window`, as Safari runs them
    // against the page's. Other scripts read the page's state.
    execute: (script: unknown, ...args: unknown[]) =>
      script === 'mobile: source'
        ? composingLetters
          ? letterKeyboard()
          : nativeSource(args[0])
        : script === 'mobile: tap'
          ? tapPoint(args[0] as {x: number; y: number})
          : script === 'mobile: doubleTap'
            ? device.onDoubleTap?.(args[0])
            : script === 'mobile: touchAndHold'
              ? device.onScreenHold?.(
                  args[0] as {x: number; y: number; duration: number},
                )
              : typeof script === 'string' &&
                  script.includes('function readTarget') &&
                  script.includes('(null)')
                ? caretAnswer()
                : typeof script === 'string' &&
                    script.includes('function readTarget')
                  ? glyphAnswer()
                  : typeof script === 'string' &&
                      script.includes('__thumbjar?.settle()')
                    ? settleMark()
                    : typeof script === 'string' &&
                        script.includes('touchCancels()')
                      ? JSON.stringify(device.touches)
                      : typeof script === 'string' &&
                          script.includes('touchEnds()')
                        ? device.touchEnds
                        : typeof script === 'function'
                          ? (script as (...args: unknown[]) => unknown)(...args)
                          : typeof script === 'string' &&
                              script.includes('__thumbjarAction')
                            ? pageScript(script, args)
                            : typeof script === 'string'
                              ? readPage(script)
                              : true,
    $: element,
    $$: (selector: unknown) => ({
      map: () => (onScreen(selector) ? ['きょう'] : []),
    }),
    // With an interval, polls as WebdriverIO 9 does: every `interval` until `timeout`, keeping a failed
    // poll's error and polling again, and rejecting with it, wrapped, at the timeout. Without one, polls a
    // few times across macrotasks, so a page promise can settle in between.
    waitUntil: async (
      predicate: () => Promise<boolean>,
      options?: {timeout?: number; interval?: number; timeoutMsg?: string},
    ) => {
      if (options?.interval !== undefined) {
        const start = Date.now()
        let lastError: unknown
        for (;;) {
          try {
            lastError = undefined
            if (await predicate()) {
              return true
            }
          } catch (error) {
            lastError = error
          }
          if (Date.now() - start + options.interval > options.timeout!) {
            if (lastError !== undefined) {
              throw new Error(
                `waitUntil condition failed with the following reason: ${(lastError as Error).message}`,
                {cause: lastError},
              )
            }
            throw new Error(options.timeoutMsg)
          }
          await new Promise((resolve) => setTimeout(resolve, options.interval))
        }
      }
      for (let poll = 0; poll < 5; poll++) {
        if (await predicate()) {
          return true
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      throw new Error(options?.timeoutMsg ?? 'condition not met')
    },
    getPageSource: () => '<page/>',
    saveScreenshot: device.saveScreenshot,
    deleteSession: device.deleteSession,
  }
})

/** The simulated keyboard, on the letters of the session's keyboard unless `device.start` says otherwise. */
function keys() {
  device.keys ??= simulator(
    device.start ??
      (device.keyboard === 'ja-JP' ? 'romaji-letters' : 'english-letters'),
    {...device.options, cycle: device.cycle},
  )
  return device.keys
}

/** The page's serialized answer to a read of its caret. */
function caretAnswer(): string {
  if (device.caret === undefined) {
    throw new Error('the test set no `device.caret` for the page to answer')
  }
  device.calls.push('read caret')
  return JSON.stringify(device.caret)
}

/** A new settle mark, which the fake page answers as settled at once, as if its quiet frames had run. */
function settleMark(): number {
  device.touches = {...device.touches, settled: device.touches.settled + 1}
  return device.touches.settled
}

/** The page's serialized answer to a read of a grapheme, with the bridge's counts of touches now. */
function glyphAnswer(): string {
  if (device.glyph === undefined) {
    throw new Error('the test set no `device.glyph` for the page to answer')
  }
  device.calls.push('read glyph')
  return JSON.stringify(
    typeof device.glyph === 'object' &&
      device.glyph !== null &&
      'glyph' in device.glyph
      ? {...device.glyph, touches: device.touches}
      : device.glyph,
  )
}

/** Tap the simulated keyboard, and put what the tap typed into the page with its events. */
async function tapKeyboard({x, y}: {x: number; y: number}) {
  const {session, state} = keys()
  const eventsBefore = state.events.length
  await session.tapAt(x, y)
  for (const event of state.events.slice(eventsBefore)) {
    device.events.push(event)
  }
  const typed = state.text
  state.text = ''
  if (typed) {
    if (device.onTyped) {
      device.onTyped(typed)
      return
    }
    device.text += typed
    device.events.push(
      {type: 'beforeinput', inputType: 'insertText', data: typed},
      {type: 'input', inputType: 'insertText', data: typed},
    )
  }
}

/** The map the walk makes of the simulated keyboard from `start`, its pages replaced by `extra`. */
export async function walkedMap(
  start: Page,
  keyboard: string,
  layout: string,
  extra: Record<string, string> = {},
) {
  const walked = await walkKeyboard(
    iosKeyboardWalk(simulator(start, {extra}).session),
  )
  return {...walked, keyboard, layout}
}

function nativeSource(options: unknown) {
  if (
    options &&
    typeof options === 'object' &&
    !('excludedAttributes' in options)
  ) {
    device.pageSources += 1
  }
  return device.caretSource || keys().session.source()
}

/**
 * The page's answer to a read of its state or boundary, serialized as Safari returns it, and then what
 * the page records in the moment after the answer went out: an event the keyboard dispatches while the
 * answer is in flight reaches the page's log too late for this read and in time for the next one.
 */
function readPage(script: string): string | boolean {
  if (script.includes('__thumbjar?.pageArrival()')) {
    return device.pageArrival
  }
  const serialized = JSON.stringify(
    script.includes('focused:')
      ? {
          state: {
            text: device.text,
            events: device.events,
            state: {foo: 'bar'},
          },
          selection: device.noSelection
            ? null
            : {
                text: device.text,
                anchor: device.text.length,
                focus: device.text.length,
                ...device.glyphSelection,
              },
          focused: true,
        }
      : {text: device.text, events: device.events},
  )
  device.onRead?.()
  return serialized
}

/** Run a page action's script against the stubbed page `window`, noting each poll of its outcome. */
function pageScript(script: string, args: unknown[]): unknown {
  if (!script.includes('__thumbjar.action')) {
    device.outcomePolls.push(Date.now())
    device.onOutcomePoll?.()
  }
  return new Function(script)(...args)
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/** The JSON the test's one driver call wrote, which the driver names after the test. */
export function callArtifact(context: {
  task: {name: string}
}): Record<string, unknown> {
  const name = slug(context.task.name)
  return JSON.parse(
    readFileSync(join(device.out, 'unit', name, '1', `${name}.json`), 'utf8'),
  ) as Record<string, unknown>
}

/** Register `actions` the way `connectJar` does. */
export function pageActions(
  actions: Record<string, (args: Json | undefined) => void | Promise<void>>,
) {
  bridge().action = async (name: string, args?: Json) => {
    if (!Object.hasOwn(actions, name)) {
      throw safariError(new Error(`Unknown page action: ${name}`), 'action')
    }
    await actions[name]!(args)
  }
}

/** The stubbed page's bridge. */
export function bridge(): Record<string, unknown> {
  return device.window.__thumbjar as Record<string, unknown>
}

/** `error` with a stack as Safari writes it, which leaves out the name and message. */
export function safariError<T extends Error>(error: T, at: string): T {
  error.stack = `${at}@http://localhost:8765/editor.html:1:1`
  return error
}

export {device}
