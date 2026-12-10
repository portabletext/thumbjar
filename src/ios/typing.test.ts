import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {PageExceptionError} from '../device/cdp.ts'
import {sleep} from '../device/util.ts'
import {
  driverRuns,
  failedStepRecords,
  slug,
  testArtifacts,
  thrownFault,
} from '../driver.ts'
import {unsupportedNote} from '../gboard/support.ts'
import {connectJar} from '../page.ts'
import type {Json, PageEvent, Step} from '../steps.ts'
import {runSteps} from '../vitest/run-steps.ts'
import {summaryLines, testOutcome} from '../vitest/summary.ts'
import {verdictTest} from '../vitest/verdict.ts'
import {runOnSimulator, simulatorUnsupportedNote} from './typing.ts'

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
  /**
   * Scratch first-tap arms, not for merge. The screen rect WebDriverAgent reports for the native text
   * view of Safari's web view, which the native arms tap the centre of, in points.
   */
  textViewRect: {x: 8, y: 70, width: 386, height: 62},
  /** Each selector whose screen rect was read, in order. */
  rects: [] as string[],
  /** The context the session was in when it sent the first tap, `undefined` until it sent one. */
  tapContext: undefined as string | undefined,
  /** Each `mobile: tap` the session sent, in order, with the point it was sent at. */
  nativeTaps: [] as Array<{x: number; y: number}>,
  /** Each W3C action chain the session performed, in order, as `perform` serializes it. */
  actions: [] as unknown[],
  /** Replaces the Return key's default events and text when set. */
  onReturn: undefined as (() => void) | undefined,
  /** The events the page records when the keyboard's Delete key is tapped. */
  deleteEvents: [] as PageEvent[],
  /** Replaces the Delete key's default effect and events when set. */
  onDelete: undefined as (() => void) | undefined,
  /** Replaces the default effect and events of a tap on any other key when set. */
  onKey: undefined as ((name: string) => void) | undefined,
  keyboard: 'ja-JP',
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
   * Scratch `no-tip` arm, not for merge: each command run outside the session, and what it answers. The
   * arm's `defaults write` is the only one src/ios makes.
   */
  execute: vi.fn(),
  commands: [] as string[],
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
  /** When each poll of a page action's outcome ran, by `Date.now()`. */
  outcomePolls: [] as number[],
  onOutcomePoll: undefined as (() => void) | undefined,
  deleteSession: vi.fn(),
  /** The out directory global setup provides, a new one for each test. */
  out: '',
}))

vi.mock('vitest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vitest')>()),
  inject: (key: string) =>
    key === 'thumbjar'
      ? {
          version: 2,
          device: 'ios',
          keyboard: device.keyboard,
          page: 'editor.html',
        }
      : key === 'thumbjarOutDir'
        ? device.out
        : undefined,
}))

vi.mock('../device/util.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../device/util.ts')>()),
  sleep: vi.fn(),
}))

vi.mock('webdriverio', () => ({remote: device.remote}))

// Scratch `no-tip` arm, not for merge: the arm writes Apple's TipKit switch into the simulator's Safari
// defaults, which is the one command src/ios runs outside the session.
vi.mock('../process.ts', () => ({execute: device.execute}))

/** The globe key's names, one per simulator language. */
const GLOBE_NAMES = new Set(['Next keyboard', '次のキーボード'])

/** The names a selector accepts, in the order its predicate lists them, empty when it names no key. */
function keyNames(selector: unknown): string[] {
  if (typeof selector !== 'string') {
    return []
  }
  return [...selector.matchAll(/name ==(?:\[c\])? ("(?:[^"\\]|\\.)*")/g)].map(
    ([, json]) => JSON.parse(json!) as string,
  )
}

/**
 * The key the simulator's keyboard has among the `selector`'s names, `undefined` when it has none. It has
 * one globe key, under the name its language gives it, and every other name the driver asks for.
 */
function keyOnKeyboard(selector: unknown): string | undefined {
  return keyNames(selector).find(
    (name) => !GLOBE_NAMES.has(name) || name === device.globe,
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
  device.noSelection = false
  device.keyboard = 'ja-JP'
  device.globe = 'Next keyboard'
  device.layout = undefined
  device.tipOnGlobe = false
  device.keyboardTip = false
  device.safariTip = false
  device.dismissed = []
  device.commands = []
  device.execute.mockReset().mockImplementation((command, args) => {
    device.commands.push([command, ...(args as string[])].join(' '))
    return Promise.resolve({status: 0, stdout: '', stderr: ''})
  })
  device.context = 'NATIVE_APP'
  device.textViewRect = {x: 8, y: 70, width: 386, height: 62}
  device.rects = []
  device.tapContext = undefined
  device.nativeTaps = []
  device.actions = []
  device.window = {__thumbjar: {state: () => ({}), field: () => ({})}}
  device.outcomePolls = []
  device.onOutcomePoll = undefined
  device.deleteSession.mockReset()
  vi.stubGlobal('window', device.window)
  const element = (selector: unknown) => ({
    waitForExist: ({timeout}: {timeout: number} = {timeout: 0}) => {
      if (
        !onScreen(selector) ||
        (keyNames(selector).length > 0 && keyOnKeyboard(selector) === undefined)
      ) {
        throw new Error(
          `element ("${String(selector)}") still not existing after ${timeout}ms`,
        )
      }
    },
    // Scratch first-tap arms, not for merge: the two reads WebDriverAgent answers a screen rect with.
    getLocation: () => {
      if (!onScreen(selector)) {
        throw notFound('getLocation', selector)
      }
      device.rects.push(String(selector))
      return {x: device.textViewRect.x, y: device.textViewRect.y}
    },
    getSize: () => {
      if (!onScreen(selector)) {
        throw notFound('getSize', selector)
      }
      return {
        width: device.textViewRect.width,
        height: device.textViewRect.height,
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
      device.tapContext ??= device.context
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
    },
  })
  device.settings = {keyboardAutocorrection: false, keyboardPrediction: false}
  device.appliesSettings = true
  device.calls = []
  device.remote.mockResolvedValue({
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
      typeof script === 'function'
        ? (script as (...args: unknown[]) => unknown)(...args)
        : // Scratch first-tap arms, not for merge: the native tap the `native-tap` arm sends, which
          // WebDriverAgent answers by tapping the point and nothing else.
          script === 'mobile: tap'
          ? mobileTap(args[0])
          : typeof script === 'string' && script.includes('__thumbjarAction')
            ? pageScript(script, args)
            : typeof script === 'string'
              ? JSON.stringify(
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
                            },
                        focused: true,
                      }
                    : {text: device.text, events: device.events},
                )
              : true,
    $: element,
    $$: (selector: unknown) => ({
      map: () => (onScreen(selector) ? ['きょう'] : []),
    }),
    // Scratch first-tap arms, not for merge: WebdriverIO's pointer action builder, which collects the
    // chain and sends it at `perform`.
    action: (type: string, params?: unknown) => pointerAction(type, params),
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
  })
})

// Scratch first-tap arms, not for merge. The two native ways of sending the first tap, as WebDriverAgent
// answers them: one `mobile: tap` at a point, and one W3C pointer chain performed in one request.

/** Send a `mobile: tap`, noting the point. A tap only reaches the screen from the native context. */
function mobileTap(args: unknown): null {
  if (device.context !== 'NATIVE_APP') {
    throw new Error("Not yet implemented for Web context: 'mobile: tap'")
  }
  const {x, y} = args as {x: number; y: number}
  device.calls.push('mobile: tap')
  device.tapContext ??= device.context
  device.nativeTaps.push({x, y})
  return null
}

/**
 * WebdriverIO's pointer action builder, as far as the arm uses it: each item is collected and `perform`
 * sends the whole chain, which WebDriverAgent answers as one tap at the chain's point.
 */
function pointerAction(type: string, params?: unknown) {
  const items: unknown[] = []
  const chain = {
    move(move: unknown) {
      items.push({type: 'pointerMove', ...(move as object)})
      return chain
    },
    down(down?: unknown) {
      items.push({type: 'pointerDown', button: 0, ...((down ?? {}) as object)})
      return chain
    },
    pause(duration: number) {
      items.push({type: 'pause', duration})
      return chain
    },
    up(up?: unknown) {
      items.push({type: 'pointerUp', button: 0, ...((up ?? {}) as object)})
      return chain
    },
    perform(skipRelease?: boolean) {
      if (device.context !== 'NATIVE_APP') {
        throw new Error(
          'Pointer actions reach the screen from the native context only',
        )
      }
      device.calls.push('actions')
      device.tapContext ??= device.context
      device.actions.push({
        type,
        ...(params as object),
        actions: items,
        skipRelease: skipRelease === true,
      })
      return Promise.resolve()
    },
  }
  return chain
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

/** Register `actions` the way `connectJar` does. */
function pageActions(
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
function bridge(): Record<string, unknown> {
  return device.window.__thumbjar as Record<string, unknown>
}

/** `error` with a stack as Safari writes it, which leaves out the name and message. */
function safariError<T extends Error>(error: T, at: string): T {
  error.stack = `${at}@http://localhost:8765/editor.html:1:1`
  return error
}

test('skips the whole case before opening a session when a later step is unsupported', async (context) => {
  device.keyboard = 'en-US'
  for (const step of [
    {type: 'type', text: 'foo'},
    {type: 'compose', letters: 'foo', commit: 'none'},
    {type: 'compose', letters: 'F', commit: 'space'},
    {type: 'compose', letters: 'foo', commit: {candidate: 'bar'}},
  ] satisfies Step[]) {
    const skip = vi.fn((reason?: string | boolean) => {
      throw new Error(String(reason))
    })
    await expect(
      runSteps({...context, skip}, [
        {type: 'compose', letters: 'foo', commit: 'space'},
        step,
      ]),
    ).rejects.toThrow('step 2')
    expect(skip.mock.calls.length).toEqual(1)
  }
  expect(device.remote.mock.calls).toEqual([])
})

test('rejects a malformed step after a valid one before opening a session, with the shape check Android uses', async (context) => {
  device.keyboard = 'ja-JP'
  const malformed = [
    {type: 'compose', letters: 'kyou'},
    {type: 'page', action: 'load'},
    {type: 'compose', text: 'foo', commit: 'space'},
    {type: 'compose', letters: 'kyou', commit: 'enter'},
    {type: 'type', text: null},
    null,
    {type: 'moveCaret'},
  ]
  const notes: string[] = []
  for (const step of malformed) {
    const skip = vi.fn((reason?: string | boolean) => {
      throw new Error(String(reason))
    })
    notes.push(
      await runSteps({...context, skip}, [
        {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        step as never,
      ]).then(
        () => 'ran',
        (error: Error) => error.message,
      ),
    )
  }
  expect({
    notes,
    sessions: device.remote.mock.calls,
    taps: device.taps,
  }).toEqual({
    notes: [
      "The iOS keyboard cannot drive step 2 (compose): a `compose` step needs a `commit`: {candidate}, 'space' or 'none'",
      'The iOS keyboard cannot drive step 2 (page): a `page` step needs a nonempty action `name`',
      'The iOS keyboard cannot drive step 2 (compose): a `compose` step taps `letters`, and a `type` step types `text`',
      "The iOS keyboard cannot drive step 2 (compose): unknown commit 'enter'",
      'The iOS keyboard cannot drive step 2 (type): `text` is None, not a string',
      'The iOS keyboard cannot drive step 2: None is not a step',
      "The iOS keyboard cannot drive step 2: unknown step type 'moveCaret'",
    ],
    sessions: [],
    taps: [],
  })
})

test('a missing Japanese candidate fails the step and skips later steps without tapping Space', async (context) => {
  // The letters reached the page, so the keys are not at fault and the failure names what the keyboard
  // did offer. Listing those candidates means querying the keyboard, which answers only in the native
  // context: the read of the page that ruled the keys out has to leave the session there.
  await expect(
    runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja-JP',
      steps: [
        {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    }).catch((error: Error) => error.message),
  ).resolves.toEqual(
    "iOS keyboard did not offer the candidate '今日' in step 1, candidates ['きょう']\nSteps:\n  1. compose: failed (Error: iOS keyboard did not offer the candidate '今日' in step 1, candidates ['きょう']), textAfter 'kyou', keys k y o u\n  2. compose: skipped (step 1 failed), textAfter None, keys none",
  )
  expect(device.taps).toEqual(['k', 'y', 'o', 'u'])
  expect(device.candidate.mock.calls).toEqual([[], [], [], [], [], [], []])
  expect(vi.mocked(sleep).mock.calls).toEqual([
    [0.5],
    [0.5],
    [0.5],
    [0.5],
    [0.5],
    [0.5],
  ])
})

test('waits for a required Japanese candidate that appears on the second lookup', async (context) => {
  device.candidate.mockReturnValueOnce(false).mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })
  expect(run).toEqual({
    text: 'kyou今日',
    selection: {anchor: 6, focus: 6},
    state: {foo: 'bar'},
    events: [
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'compositionend'},
    ],
    steps: [
      {
        type: 'compose',
        status: 'done',
        textAfter: 'kyou今日',
        selectionAfter: {anchor: 6, focus: 6},
        focusedAfter: true,
        stateAfter: {foo: 'bar'},
        events: [
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'compositionend'},
        ],
        keys: ['k', 'y', 'o', 'u', '今日'],
      },
    ],
  })
  expect(device.candidate.mock.calls).toEqual([[], []])
  expect(vi.mocked(sleep).mock.calls).toEqual([[0.5]])
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', '今日'])
})

test('stops waiting for a required Japanese candidate when the signal aborts', async (context) => {
  const controller = new AbortController()
  const reason = new Error('candidate wait aborted')
  device.candidate.mockReturnValueOnce(false).mockReturnValue(true)
  vi.mocked(sleep).mockImplementationOnce(() => {
    controller.abort(reason)
    return Promise.resolve()
  })

  await expect(
    runOnSimulator(
      {...context, signal: controller.signal},
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'ja-JP',
        steps: [
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        ],
        out: device.out,
      },
    ).catch((error: Error) => error.cause),
  ).resolves.toEqual(reason)
  expect.soft(device.candidate.mock.calls).toEqual([[]])
  expect.soft(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

test('records page boundaries and taps each letter once in each compose step', async (context) => {
  device.keyboard = 'en-US'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'compose', letters: 'foo', commit: 'space'},
    ],
    out: device.out,
  })
  expect(device.candidate.mock.calls).toEqual([])
  expect(vi.mocked(sleep).mock.calls).toEqual([])
  expect(run).toEqual({
    text: 'foospacefoospace',
    selection: {anchor: 16, focus: 16},
    state: {foo: 'bar'},
    events: [
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
    ],
    steps: [
      {
        type: 'compose',
        status: 'done',
        textAfter: 'foospace',
        selectionAfter: {anchor: 8, focus: 8},
        focusedAfter: true,
        stateAfter: {foo: 'bar'},
        events: [
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
        ],
        keys: ['f', 'o', 'o', 'space'],
      },
      {
        type: 'compose',
        status: 'done',
        textAfter: 'foospacefoospace',
        selectionAfter: {anchor: 16, focus: 16},
        focusedAfter: true,
        stateAfter: {foo: 'bar'},
        events: [
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
        ],
        keys: ['f', 'o', 'o', 'space'],
      },
    ],
  })
})

test('a dropped first tap fails with the letter missing instead of tapping it again', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.dropped = true
  device.keyboard = 'en-US'
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'compose', letters: 'bar', commit: 'space'},
    ],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(ended).resolves.toEqual(
    "the page did not record the step's input within 5000 ms\nSteps:\n  1. compose: failed (Error: the page did not record the step's input within 5000 ms), textAfter 'oospace', keys f o o space\n  2. compose: skipped (step 1 failed), textAfter None, keys none",
  )
  expect(device.taps).toEqual(['f', 'o', 'o', 'space'])
  expect(device.text).toEqual('oospace')
})

test('switches to the Japanese keyboard on a simulator whose globe key is 次のキーボード', async (context) => {
  // A simulator set to Japanese names the globe key 次のキーボード and has no 'Next keyboard'.
  device.globe = '次のキーボード'
  device.layout = 'en'
  device.candidate.mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })
  expect(run.text).toEqual('kyou今日')
  expect(device.taps).toEqual(['次のキーボード', 'k', 'y', 'o', 'u', '今日'])
})

test("dismisses the keyboard tip the first globe tap opens, and types once it's gone", async (context) => {
  // A simulator nobody has used yet opens iOS's one-time keyboard tip on the first globe tap. It covers
  // the keyboard, so every key after it is found and clicked and types nothing.
  device.globe = '次のキーボード'
  device.layout = 'en'
  device.tipOnGlobe = true
  device.candidate.mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })
  expect(run.text).toEqual('kyou今日')
  // Dismissed on the globe tap that opened it, before the first letter.
  expect(device.dismissed).toEqual([{tip: 'keyboard', afterTaps: 1}])
  expect(device.taps).toEqual(['次のキーボード', 'k', 'y', 'o', 'u', '今日'])
})

test("dismisses Safari's tip popover before the first tap", async (context) => {
  // The popover swallows every tap under it, so a dismissal that came after the first key would leave
  // the field empty.
  device.keyboard = 'en-US'
  device.safariTip = true
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
    out: device.out,
  })
  expect(run.text).toEqual('foospace')
  expect(device.dismissed).toEqual([{tip: 'safari', afterTaps: 0}])
  expect(device.taps).toEqual(['f', 'o', 'o', 'space'])
})

test('taps that type nothing fail the step naming them, instead of a later failure about the page', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  // As when something covers the keyboard: the keys are found and clicked, and the field stays empty.
  device.onKey = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual(
    "the keys f o o space typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard\nSteps:\n  1. compose: failed (Error: the keys f o o space typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard), textAfter '', keys f o o space",
  )
  expect(device.taps).toEqual(['f', 'o', 'o', 'space'])
})

test("a Japanese candidate the keyboard never saw the letters for fails on the keys, not on the keyboard's dictionary", async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.onKey = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual(
    "the keys k y o u typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard\nSteps:\n  1. compose: failed (Error: the keys k y o u typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard), textAfter '', keys k y o u",
  )
  expect(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

test('a backspace step whose Delete keys remove nothing fails naming them', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  device.onDelete = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace', times: 2}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual(
    "the keys delete delete typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard\nSteps:\n  1. backspace: failed (Error: the keys delete delete typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard), textAfter 'foo', keys delete delete",
  )
  expect(device.taps).toEqual(['delete', 'delete'])
})

test('a backspace step succeeds when the page reports no selection, since the caret may be where Delete removes nothing', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  device.noSelection = true
  device.onDelete = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace'}],
    out: device.out,
  }).then((run) =>
    run.steps.map(({type, status, textAfter}) => ({type, status, textAfter})),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual([
    {type: 'backspace', status: 'done', textAfter: 'foo'},
  ])
  expect(device.taps).toEqual(['delete'])
})

test('a backspace step on an empty field succeeds, since Delete there removes nothing by right', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.onDelete = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace'}],
    out: device.out,
  }).then((run) => run.steps)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual([
    {
      type: 'backspace',
      status: 'done',
      textAfter: '',
      selectionAfter: {anchor: 0, focus: 0},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [],
      keys: ['delete'],
    },
  ])
})

test('an iOS session fault before a typing tap ends faulted', async (context) => {
  device.keyboard = 'en-US'
  device.remote.mockRejectedValueOnce(new Error('session failed'))
  await expect(
    runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
  ).rejects.toThrow('session failed')
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.taps).toEqual([])
})

test('an iOS session turns on autocorrect and predictive text before typing', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(device.settings).toEqual({
    keyboardAutocorrection: true,
    keyboardPrediction: true,
  })
  // Before the page opens and the field is focused, so the keyboard comes up with them on.
  expect(device.calls.slice(0, 3)).toEqual([
    'updateSettings',
    'getSettings',
    'url',
  ])
})

test('an iOS session gives POST /session at least as long as Appium may launch WebDriverAgent', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const [options] = device.remote.mock.calls.at(-1)!
  // Appium answers `POST /session` only once WebDriverAgent is up. A client that gave up first would ask
  // for a second session while the first one's launch was still running, and that one fails with
  // "WebDriverAgent is not initialized".
  expect(options.connectionRetryTimeout).toBeGreaterThanOrEqual(
    options.capabilities['appium:wdaLaunchTimeout'],
  )
})

test('an iOS session turns off transport retries', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const [options] = device.remote.mock.calls.at(-1)!
  // A second `POST /session` would abandon a WebDriverAgent launch still in progress, and a re-sent tap
  // would type its key twice.
  expect(options.connectionRetryCount).toEqual(0)
})

test('an iOS session opens on the simulator THUMBJAR_IOS_UDID and THUMBJAR_IOS_VERSION select, and ignores UDID and IOS_VERSION', async (context) => {
  device.keyboard = 'en-US'
  vi.stubEnv('THUMBJAR_IOS_UDID', 'udid-a')
  vi.stubEnv('THUMBJAR_IOS_VERSION', '26.1')
  vi.stubEnv('UDID', 'udid-b')
  vi.stubEnv('IOS_VERSION', '18.0')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  vi.stubEnv('THUMBJAR_IOS_UDID', undefined)
  vi.stubEnv('THUMBJAR_IOS_VERSION', undefined)
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(
    device.remote.mock.calls.map(([options]) => [
      options.capabilities['appium:udid'],
      options.capabilities['appium:platformVersion'],
    ]),
  ).toEqual([
    ['udid-a', '26.1'],
    [undefined, undefined],
  ])
})

test('an iOS session that WebDriverAgent leaves with autocorrect off ends faulted before a typing tap', async (context) => {
  device.keyboard = 'en-US'
  device.appliesSettings = false
  await expect(
    runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
  ).rejects.toThrow(
    'WebDriverAgent did not apply the keyboard settings: keyboardAutocorrection is false, not true, keyboardPrediction is false, not true',
  )
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.calls).toEqual(['updateSettings', 'getSettings'])
})

test('an iOS fault after a typing tap ends inconclusive', async (context) => {
  await expect(
    runSteps(context, [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ]),
  ).rejects.toThrow('did not offer the candidate')
  expect(driverRuns.at(-1)?.state).toEqual('inconclusive')
  expect(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

test("lists the page source, screenshot and result JSON of each of a test's calls", async (context) => {
  device.keyboard = 'en-US'
  for (const letters of ['foo', 'bar']) {
    await runSteps(context, [{type: 'compose', letters, commit: 'space'}])
  }
  device.keyboard = 'ja-JP'
  device.candidate.mockReturnValue(true)
  await runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ])

  const name = slug(context.task.name)
  expect({
    artifacts: testArtifacts(context.task),
    records: failedStepRecords(driverRuns.at(-1)!),
  }).toEqual({
    artifacts: [
      // The unit project's name, which the calls on both keyboards share.
      ...[1, 2, 3].flatMap((call) =>
        ['json', 'png', 'xml'].map(
          (extension) => `unit/${name}/${call}/${name}.${extension}`,
        ),
      ),
    ],
    records: undefined,
  })
})

test('keeps the step records of a failed step for the verdict, and lists no screenshot that failed', async (context) => {
  device.saveScreenshot.mockRejectedValue(new Error('screenshot failed'))
  await expect(
    runSteps(context, [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'compose', letters: 'foo', commit: 'space'},
    ]),
  ).rejects.toThrow('did not offer the candidate')

  const run = driverRuns.at(-1)!
  const name = slug(context.task.name)
  expect({
    artifacts: testArtifacts(context.task),
    records: failedStepRecords(run)?.map(({status, keys, reason}) => ({
      status,
      keys,
      reason,
    })),
    fault: thrownFault(run),
  }).toEqual({
    artifacts: [`unit/${name}/1/${name}.json`, `unit/${name}/1/${name}.xml`],
    records: [
      {
        status: 'failed',
        keys: ['k', 'y', 'o', 'u'],
        reason:
          "Error: iOS keyboard did not offer the candidate '今日' in step 1, candidates ['きょう']",
      },
      {status: 'skipped', keys: [], reason: 'step 1 failed'},
    ],
    fault: expect.stringMatching(
      /^iOS keyboard did not offer the candidate '今日' in step 1/,
    ),
  })
})

test("records the abort reason of a test that times out before the driver's cleanup settles, also for a call waiting behind it", async (context) => {
  const controller = new AbortController()
  const reason = new Error('Test timed out in 100ms.')
  let openSession!: () => void
  const session = device.remote.getMockImplementation()
  device.remote.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        openSession = () => resolve(session!())
      }),
  )
  device.keyboard = 'en-US'
  const options = {
    steps: [
      {type: 'compose' as const, letters: 'foo', commit: 'space' as const},
    ],
  }
  const timedOut = {...context, signal: controller.signal}
  const earlier = driverRuns.length
  const first = runSteps(timedOut, options.steps)
  first.catch(() => {})
  await vi.waitFor(() => expect(openSession).toBeTypeOf('function'))
  const queued = runSteps(timedOut, options.steps)
  queued.catch(() => {})
  await vi.waitFor(() => expect(driverRuns.length).toEqual(earlier + 2))
  const [firstRun, queuedRun] = driverRuns.slice(earlier)

  controller.abort(reason)

  // Both calls are still pending: the first waits on its session, the second behind the first.
  expect([thrownFault(firstRun!), thrownFault(queuedRun!)]).toEqual([
    'Test timed out in 100ms.',
    'Test timed out in 100ms.',
  ])
  openSession()
  await expect(first).rejects.toBe(reason)
  await expect(queued).rejects.toBe(reason)
  expect([firstRun!.state, queuedRun!.state]).toEqual(['aborted', 'aborted'])
})

test('a page step awaits the action with its args in Safari and records its boundary', async (context) => {
  device.keyboard = 'en-US'
  const calls: unknown[] = []
  pageActions({
    load: async (args) => {
      calls.push(args)
      await new Promise((resolve) => setTimeout(resolve, 0))
      device.text = String(args)
      device.events.push({type: 'load'})
    },
    reset: () => {
      calls.push('reset')
    },
  })
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'page', name: 'load', args: 'foo'},
      {type: 'compose', letters: 'bar', commit: 'space'},
      {type: 'page', name: 'reset'},
    ],
    out: device.out,
  })
  expect(calls).toEqual(['foo', 'reset'])
  expect(device.taps).toEqual(['b', 'a', 'r', 'space'])
  expect(run.steps).toEqual([
    {
      type: 'page',
      status: 'done',
      textAfter: 'foo',
      selectionAfter: {anchor: 3, focus: 3},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [{type: 'load'}],
      keys: [],
    },
    {
      type: 'compose',
      status: 'done',
      textAfter: 'foobarspace',
      selectionAfter: {anchor: 11, focus: 11},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [
        {type: 'input'},
        {type: 'input'},
        {type: 'input'},
        {type: 'input'},
      ],
      keys: ['b', 'a', 'r', 'space'],
    },
    {
      type: 'page',
      status: 'done',
      textAfter: 'foobarspace',
      selectionAfter: {anchor: 11, focus: 11},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [],
      keys: [],
    },
  ])
})

test('an unknown page action ends the call as a page exception and skips the later steps', async (context) => {
  device.keyboard = 'en-US'
  pageActions({})
  const error = await runSteps(context, [
    {type: 'page', name: 'missing', args: {offset: 1}},
    {type: 'compose', letters: 'foo', commit: 'space'},
  ]).catch((thrown: Error) => thrown)

  expect({
    isPageException: (error as Error).cause instanceof PageExceptionError,
    message: (error as Error).message,
    run: driverRuns.at(-1),
    taps: device.taps,
  }).toEqual({
    isPageException: true,
    message: [
      'Uncaught in `window.__thumbjar.action("missing", {"offset":1})`: Error: Unknown page action: missing',
      'action@http://localhost:8765/editor.html:1:1',
      'Steps:',
      '  1. page: failed (PageExceptionError: Uncaught in `window.__thumbjar.action("missing", {"offset":1})`: Error: Unknown page action: missing',
      "action@http://localhost:8765/editor.html:1:1), textAfter '', keys none",
      '  2. compose: skipped (step 1 failed), textAfter None, keys none',
    ].join('\n'),
    run: {
      test: context.task.name,
      fails: false,
      state: 'page-exception',
      taps: [{keys: [], events: []}],
      pageException:
        'Uncaught in `window.__thumbjar.action("missing", {"offset":1})`: Error: Unknown page action: missing\naction@http://localhost:8765/editor.html:1:1',
    },
    taps: [],
  })
})

test('a page action that throws fails its step with the page exception, its stack included', async (context) => {
  device.keyboard = 'en-US'
  pageActions({
    select: () => {
      throw safariError(new TypeError('no such offset'), 'select')
    },
  })
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'select'}],
    out: device.out,
  }).catch((thrown: Error) => thrown)
  const description =
    'Uncaught in `window.__thumbjar.action("select", null)`: TypeError: no such offset\nselect@http://localhost:8765/editor.html:1:1'
  expect({
    cause: (error as Error).cause,
    message: (error as Error).message.split('\nSteps:')[0],
  }).toEqual({
    cause: new PageExceptionError(description),
    message: description,
  })
})

test('keeps a stack that already starts with the error, and describes a thrown non-Error by its string', async (context) => {
  device.keyboard = 'en-US'
  pageActions({
    node: () => {
      const error = new RangeError('too far')
      error.stack = 'RangeError: too far\n    at node (editor.js:2:3)'
      throw error
    },
    value: () => {
      throw {toString: () => 'not an error', stack: 'ignored'}
    },
    hostile: () => {
      throw {
        toString: () => {
          throw new Error('no string')
        },
      }
    },
  })
  const messages: unknown[] = []
  for (const name of ['node', 'value', 'hostile']) {
    messages.push(
      await runOnSimulator(context, {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps: [{type: 'page', name}],
        out: device.out,
      }).catch((thrown: Error) => (thrown.cause as Error).message),
    )
  }
  expect(messages).toEqual([
    'Uncaught in `window.__thumbjar.action("node", null)`: RangeError: too far\n    at node (editor.js:2:3)',
    'Uncaught in `window.__thumbjar.action("value", null)`: not an error',
    'Uncaught in `window.__thumbjar.action("hostile", null)`: no description',
  ])
})

test('a page action that throws synchronously fails its step with the page exception', async (context) => {
  device.keyboard = 'en-US'
  bridge().action = () => {
    throw safariError(new TypeError('not ready'), 'action')
  }
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'load'}],
    out: device.out,
  }).catch((thrown: Error) => thrown)
  expect((error as Error).cause).toEqual(
    new PageExceptionError(
      'Uncaught in `window.__thumbjar.action("load", null)`: TypeError: not ready\naction@http://localhost:8765/editor.html:1:1',
    ),
  )
})

test('a page action whose outcome the page lost fails its step as navigation, as no page exception', async (context) => {
  device.keyboard = 'en-US'
  pageActions({
    navigate: async () => {
      // A new document holds none of the old one's globals.
      delete device.window.__thumbjarAction
      await new Promise<void>(() => {})
    },
  })
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'navigate'}],
    out: device.out,
  }).catch((thrown: Error) => thrown)
  expect({
    isPageException: (error as Error).cause instanceof PageExceptionError,
    message: (error as Error).message.split('\n')[0],
  }).toEqual({
    isPageException: false,
    message:
      "page action 'navigate' lost its outcome: the page navigated while it ran",
  })
})

test('an earlier action that settles late does not settle a later page step', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  let settleOld!: () => void
  pageActions({
    old: () =>
      new Promise<void>((resolve) => {
        settleOld = resolve
      }),
    new: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      throw safariError(new Error('new failed'), 'new')
    },
  })
  const options = {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US' as const,
    out: device.out,
  }
  // The earlier call stops waiting on its action at the deadline, and the action keeps running in the page.
  const earlier = runOnSimulator(context, {
    ...options,
    steps: [{type: 'page', name: 'old'}],
  }).catch((thrown: Error) => thrown.message.split('\n')[0])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await earlier).toEqual(
    "page action 'old' did not settle within 10 seconds",
  )
  device.onOutcomePoll = () => settleOld()
  const later = runOnSimulator(context, {
    ...options,
    steps: [{type: 'page', name: 'new'}],
  }).catch((thrown: Error) => (thrown.cause as Error).message)
  await vi.advanceTimersByTimeAsync(1000)
  // Settled by the earlier action, the later step would have passed and polled no more.
  expect({message: await later, polls: device.outcomePolls.length}).toEqual({
    message: expect.stringMatching(
      /^Uncaught in `window\.__thumbjar\.action\("new", null\)`: Error: new failed/,
    ),
    polls: 101 + 6,
  })
})

test('a page action that never settles fails its step naming the action after 10 seconds of polls 100 ms apart, as no page exception', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  pageActions({hang: () => new Promise<void>(() => {})})
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'hang'}],
    out: device.out,
  }).then(
    () => {
      throw new Error('the page step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  const first = device.outcomePolls[0]!
  expect({
    isPageException: error.cause instanceof PageExceptionError,
    message: error.message.split('\n')[0],
    polls: device.outcomePolls.length,
    gaps: [
      ...new Set(
        device.outcomePolls
          .slice(1)
          .map((at, index) => at - device.outcomePolls[index]!),
      ),
    ],
    endedAfter: at - first,
  }).toEqual({
    isPageException: false,
    message: "page action 'hang' did not settle within 10 seconds",
    polls: 101,
    gaps: [100],
    endedAfter: 10_000,
  })
})

test('aborting a page step stops its polls at once with the abort reason', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  pageActions({hang: () => new Promise<void>(() => {})})
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  device.onOutcomePoll = () => {
    if (device.outcomePolls.length === 1) {
      setTimeout(() => controller.abort(reason), 250)
    }
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'page', name: 'hang'}],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the page step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    polls: device.outcomePolls.length,
    endedAfter: at - device.outcomePolls[0]!,
  }).toEqual({cause: reason, polls: 3, endedAfter: 250})
})

test("a page exception survives an abort during the failed step's cleanup, and fails the test in its verdict", async (context) => {
  device.keyboard = 'en-US'
  pageActions({})
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let releaseCleanup!: () => void
  device.deleteSession.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        releaseCleanup = resolve
      }),
  )
  const ended = runSteps({...context, signal: controller.signal}, [
    {type: 'page', name: 'missing'},
  ]).catch((thrown: Error) => thrown)
  await vi.waitFor(() => expect(releaseCleanup).toBeTypeOf('function'))
  controller.abort(reason)
  releaseCleanup()
  const error = (await ended) as Error

  const run = driverRuns.at(-1)!
  const pageException =
    'Uncaught in `window.__thumbjar.action("missing", null)`: ' +
    'Error: Unknown page action: missing\naction@http://localhost:8765/editor.html:1:1'
  const outcome = testOutcome({passed: false, fails: false, run})
  expect({
    cause: error.cause instanceof PageExceptionError,
    state: run.state,
    pageException: run.pageException,
    reason: run.reason,
    outcome,
    verdictReason: verdictTest({
      project: 'ios',
      platform: 'ios',
      file: 'editor.test.ts',
      name: run.test,
      outcome,
      errorMessage: error.message,
      run,
      fault: thrownFault(run),
      artifacts: [],
    }).reason,
    summary: summaryLines(
      'editor.test.ts',
      [{name: run.test, outcome, pageException: run.pageException}],
      [run],
    )
      .split('\n')
      .find((line) => line.startsWith('| 1 |')),
  }).toEqual({
    cause: true,
    state: 'page-exception',
    pageException,
    reason: undefined,
    outcome: 'failed',
    verdictReason: pageException,
    summary: `| 1 | ${run.test} | failed |  | Uncaught in 'window.__thumbjar.action("missing", null)': Error: Unknown page action: missing |`,
  })
})

test('an abort before the page step fails still ends the call aborted', async (context) => {
  device.keyboard = 'en-US'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  pageActions({
    fail: () => {
      controller.abort(reason)
      throw new Error('after the abort')
    },
  })
  // Before the fix, the poll kept going for the whole 10 seconds after the abort.
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  const ended = runSteps({...context, signal: controller.signal}, [
    {type: 'page', name: 'fail'},
  ]).then(
    () => 'returned',
    () => 'rejected',
  )
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await ended).toEqual('rejected')
  const run = driverRuns.at(-1)!
  expect({
    state: run.state,
    aborted: run.reason?.includes('Test timed out in 5000ms.'),
    pageException: run.pageException,
  }).toEqual({state: 'aborted', aborted: true, pageException: undefined})
})

test('skips a case with the same note as Android, apart from the keyboard name', () => {
  const steps = new Array<Step>(5)
  steps[1] = null as never
  steps[2] = {type: 'compose', letters: 'kyou'} as never
  steps[3] = {type: 'moveCaret'} as never
  steps[4] = {type: 'enter'}
  const ios = simulatorUnsupportedNote({
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps,
    out: device.out,
  })
  expect(ios).toEqual(
    unsupportedNote(steps, 'ja-JP')?.replace('Gboard', 'The iOS keyboard'),
  )
  expect(ios).toEqual(
    "The iOS keyboard cannot drive step 1: None is not a step; step 2: None is not a step; step 3 (compose): a `compose` step needs a `commit`: {candidate}, 'space' or 'none'; step 4: unknown step type 'moveCaret'",
  )
})

test('names a step only one keyboard cannot drive in the same sentence, with its own reason', () => {
  const steps: Step[] = [
    {type: 'enter'},
    {type: 'compose', letters: 'F', commit: 'space'},
  ]
  expect({
    ios: simulatorUnsupportedNote({
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps,
      out: device.out,
    }),
    android: unsupportedNote(steps, 'en-US'),
  }).toEqual({
    ios: 'The iOS keyboard cannot drive step 2 (compose): iOS simulator supports lowercase a-z letter keys only',
    android:
      "Gboard cannot drive step 2 (compose): `letters` names keys by their lowercase letter, and 'F' depends on Gboard's Shift state, so use 'f'",
  })
})

test('runs cases with page steps on the simulator', () => {
  expect(
    simulatorUnsupportedNote({
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'page', name: 'load', args: 'foo'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    }),
  ).toEqual(undefined)
})

test('an enter step taps Return after an English word and records its boundary', async (context) => {
  device.keyboard = 'en-US'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'enter'},
    ],
    out: device.out,
  })
  expect(device.taps).toEqual(['f', 'o', 'o', 'space', 'Return'])
  expect(run.steps[1]).toEqual({
    type: 'enter',
    status: 'done',
    textAfter: 'foospace\n',
    selectionAfter: {anchor: 9, focus: 9},
    focusedAfter: true,
    stateAfter: {foo: 'bar'},
    events: [
      {type: 'beforeinput', inputType: 'insertParagraph'},
      {type: 'input', inputType: 'insertParagraph'},
    ],
    keys: ['Return'],
  })
})

test('an enter step whose Return the page records no event for still succeeds after settling 1.5 seconds', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  // As in a single-line field, Return changes nothing and the page records nothing.
  device.returnEvents = []
  device.returnText = ''
  let tappedAt = 0
  device.onReturn = () => {
    tappedAt = Date.now()
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}],
    out: device.out,
  }).then((run) => ({run, at: Date.now()}))
  await vi.advanceTimersByTimeAsync(20_000)
  const {run, at} = await ended
  expect({taps: device.taps, settled: at - tappedAt}).toEqual({
    taps: ['Return'],
    settled: 1500,
  })
  expect(run.steps).toEqual([
    {
      type: 'enter',
      status: 'done',
      textAfter: '',
      selectionAfter: {anchor: 0, focus: 0},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [],
      keys: ['Return'],
    },
  ])
})

test('an enter step records a line break the page prevented, and the text stays unchanged', async (context) => {
  device.keyboard = 'en-US'
  device.returnEvents = [
    {type: 'beforeinput', inputType: 'insertLineBreak', defaultPrevented: true},
  ]
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}],
    out: device.out,
  })
  expect(
    run.steps.map(({status, textAfter, events, keys}) => ({
      status,
      textAfter,
      events,
      keys,
    })),
  ).toEqual([
    {
      status: 'done',
      textAfter: '',
      events: [
        {
          type: 'beforeinput',
          inputType: 'insertLineBreak',
          defaultPrevented: true,
        },
      ],
      keys: ['Return'],
    },
  ])
})

test('an enter step after a committed Japanese word taps Return once', async (context) => {
  device.candidate.mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ],
    out: device.out,
  })
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', '今日', 'Return'])
  expect(
    run.steps.map(({type, status, keys}) => ({type, status, keys})),
  ).toEqual([
    {type: 'compose', status: 'done', keys: ['k', 'y', 'o', 'u', '今日']},
    {type: 'enter', status: 'done', keys: ['Return']},
  ])
})

test('an enter step after a Japanese word committed by Space and Return taps Return once more', async (context) => {
  let returns = 0
  // The first Return commits the conversion; the enter step's Return emits nothing here.
  device.onReturn = () => {
    returns++
    if (returns === 1) {
      device.events.push({type: 'compositionend'})
    }
  }
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'enter'},
    ],
    out: device.out,
  })
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', 'space', 'Return', 'Return'])
  expect(
    run.steps.map(({type, status, keys}) => ({type, status, keys})),
  ).toEqual([
    {
      type: 'compose',
      status: 'done',
      keys: ['k', 'y', 'o', 'u', 'space', 'Return'],
    },
    {type: 'enter', status: 'done', keys: ['Return']},
  ])
})

test('aborting during an enter step stops its settle at once with the abort reason, and taps nothing more', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onReturn = () => {
    tappedAt = Date.now()
    setTimeout(() => controller.abort(reason), 250)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'enter'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the enter step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['Return'], endedAfter: 250})
})

test('aborting while the Return tap is in flight ends the enter step without waiting to settle', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onReturn = () => {
    tappedAt = Date.now()
    controller.abort(reason)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'enter'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the enter step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['Return'], endedAfter: 0})
})

test('runs cases with enter and backspace steps on the simulator', () => {
  const note = (steps: Step[]) =>
    simulatorUnsupportedNote({
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja-JP',
      steps,
      out: device.out,
    })
  expect({
    enter: note([
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ]),
    backspace: note([{type: 'enter'}, {type: 'backspace'}]),
  }).toEqual({enter: undefined, backspace: undefined})
})

test('skips a backspace step whose times is not a positive integer, as on Android', () => {
  const note = (times: number) =>
    simulatorUnsupportedNote({
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'backspace', times}],
      out: device.out,
    })
  expect([0, -1, 1.5, Infinity].map(note)).toEqual([
    'The iOS keyboard cannot drive step 1 (backspace): `times` is 0, not a positive integer',
    'The iOS keyboard cannot drive step 1 (backspace): `times` is -1, not a positive integer',
    'The iOS keyboard cannot drive step 1 (backspace): `times` is 1.5, not a positive integer',
    'The iOS keyboard cannot drive step 1 (backspace): `times` is Infinity, not a positive integer',
  ])
})

test('a backspace step with no times taps Delete once and records the removed character', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'foo'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace'}],
    out: device.out,
  })
  expect(device.taps).toEqual(['delete'])
  expect(run.steps).toEqual([
    {
      type: 'backspace',
      status: 'done',
      textAfter: 'fo',
      selectionAfter: {anchor: 2, focus: 2},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [
        {type: 'beforeinput', inputType: 'deleteContentBackward'},
        {type: 'input', inputType: 'deleteContentBackward'},
      ],
      keys: ['delete'],
    },
  ])
})

test('a backspace step with `times` taps Delete that many times and records the deleted characters', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'foobar'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace', times: 3}],
    out: device.out,
  })
  expect(device.taps).toEqual(['delete', 'delete', 'delete'])
  expect(run.steps[0]).toEqual({
    type: 'backspace',
    status: 'done',
    textAfter: 'foo',
    selectionAfter: {anchor: 3, focus: 3},
    focusedAfter: true,
    stateAfter: {foo: 'bar'},
    events: [
      {type: 'beforeinput', inputType: 'deleteContentBackward'},
      {type: 'input', inputType: 'deleteContentBackward'},
      {type: 'beforeinput', inputType: 'deleteContentBackward'},
      {type: 'input', inputType: 'deleteContentBackward'},
      {type: 'beforeinput', inputType: 'deleteContentBackward'},
      {type: 'input', inputType: 'deleteContentBackward'},
    ],
    keys: ['delete', 'delete', 'delete'],
  })
})

test('a backspace step settles once after the last tap for 1.5 seconds', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const tappedAt: number[] = []
  device.onDelete = () => {
    tappedAt.push(Date.now())
    device.text = [...device.text].slice(0, -1).join('')
    device.events.push(...device.deleteEvents)
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace', times: 2}],
    out: device.out,
  }).then((run) => ({run, at: Date.now()}))
  await vi.advanceTimersByTimeAsync(20_000)
  const {at} = await ended
  expect({
    taps: device.taps,
    gaps: tappedAt.slice(1).map((time, index) => time - tappedAt[index]!),
    settledAfterLast: at - tappedAt.at(-1)!,
  }).toEqual({
    taps: ['delete', 'delete'],
    gaps: [0],
    settledAfterLast: 1500,
  })
})

test('a backspace step on the Japanese keyboard taps the Delete key once per times', async (context) => {
  device.text = 'あ'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'backspace'}],
    out: device.out,
  })
  expect(device.taps).toEqual(['delete'])
  expect(
    run.steps.map(({type, status, keys}) => ({type, status, keys})),
  ).toEqual([{type: 'backspace', status: 'done', keys: ['delete']}])
})

test('aborting during a backspace step stops its settle at once with the abort reason, and taps nothing more', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onDelete = () => {
    tappedAt = Date.now()
    setTimeout(() => controller.abort(reason), 250)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'backspace'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the backspace step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['delete'], endedAfter: 250})
})

test('aborting while a Delete tap is in flight ends the backspace step without tapping again or settling', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onDelete = () => {
    tappedAt = Date.now()
    controller.abort(reason)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'backspace', times: 3},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the backspace step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['delete'], endedAfter: 0})
})

/**
 * A page in jsdom whose `textarea` the real `connectJar` connects, with `actions`. Safari's scripts run in
 * the page, and Return and Delete edit the field the page has connected, firing `beforeinput` and `input`.
 * `remount` disconnects the page, which connects again, a new field, once the driver read it while it was
 * disconnected, as a page that re-renders its editor does; with `never`, it stays disconnected.
 */
async function useConnectedPage(
  actions: (
    page: ConnectedPage,
  ) => NonNullable<Parameters<typeof connectJar>[0]['actions']> = () => ({}),
  getState?: () => unknown,
) {
  const dom = new JSDOM('<textarea></textarea>', {
    url: 'http://localhost:8765/editor.html',
    runScripts: 'outside-only',
  })
  const {window} = dom
  for (const global of [
    'window',
    'document',
    'InputEvent',
    'CompositionEvent',
    'HTMLTextAreaElement',
    'HTMLInputElement',
  ] as const) {
    vi.stubGlobal(global, global === 'window' ? window : window[global])
  }
  const page: ConnectedPage = {
    field: () => window.document.querySelector('textarea')!,
    connect: () => {
      const field = window.document.querySelector('textarea')!
      page.disconnect = connectJar({
        field,
        getText: () => field.value,
        actions: actions(page),
        ...(getState && {getState}),
      })
    },
    disconnect: () => {},
    remount: ({never = false} = {}) => {
      page.disconnect()
      const field = window.document.createElement('textarea')
      field.value = page.field().value
      window.document.body.replaceChildren(field)
      page.reconnect = !never
    },
    reconnect: false,
    disconnectedReads: 0,
    beforeScript: () => {},
    edit: (inputType, edit) => {
      const field = page.field()
      field.dispatchEvent(new window.InputEvent('beforeinput', {inputType}))
      field.value = edit(field.value)
      field.setSelectionRange(field.value.length, field.value.length)
      field.dispatchEvent(new window.InputEvent('input', {inputType}))
    },
  }
  page.connect()
  device.onReturn = () => page.edit('insertLineBreak', (text) => `${text}\n`)
  device.onDelete = () =>
    page.edit('deleteContentBackward', (text) => text.slice(0, -1))
  device.onKey = (name) =>
    page.edit('insertText', (text) => text + (name === 'space' ? ' ' : name))
  const session = await device.remote()
  device.remote.mockClear()
  device.remote.mockResolvedValue({
    ...session,
    // Polls with WebdriverIO's defaults, every 100 ms for up to 5 seconds, retrying a poll that threw.
    waitUntil: (
      predicate: () => Promise<boolean>,
      options?: {timeout?: number; interval?: number; timeoutMsg?: string},
    ) =>
      session.waitUntil(predicate, {interval: 100, timeout: 5000, ...options}),
    execute: (script: unknown, ...args: unknown[]) => {
      if (typeof script === 'function') {
        return (script as (...args: unknown[]) => unknown)(...args)
      }
      page.beforeScript(String(script))
      const disconnected = !('__thumbjar' in window)
      const result = (
        window.eval(`(function () {\n${String(script)}\n})`) as (
          ...args: unknown[]
        ) => unknown
      )(...args)
      if (disconnected && String(script).includes('__thumbjar')) {
        page.disconnectedReads += 1
        if (page.reconnect) {
          page.reconnect = false
          page.connect()
        }
      }
      return result
    },
  })
  return page
}

type ConnectedPage = {
  field: () => HTMLTextAreaElement
  connect: () => void
  disconnect: () => void
  remount: (options?: {never?: boolean}) => void
  reconnect: boolean
  disconnectedReads: number
  beforeScript: (script: string) => void
  edit: (inputType: string, edit: (text: string) => string) => void
}

/** Each event as its type and input type, or its data when it has some. */
function described(events: PageEvent[]): string[] {
  return events.map(
    (event) => `${event.type} ${String(event.data ?? event.inputType)}`,
  )
}

test('a page that re-mounts its field after an input is waited for, and its events before and after stay in order in the steps and the run', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  device.onReturn = () => {
    page.edit('insertLineBreak', (text) => `${text}\n`)
    page.remount()
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}, {type: 'backspace'}],
    out: device.out,
  })
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    steps: run.steps.map((step) => [step.status, ...described(step.events)]),
    events: described(run.events),
    text: run.text,
    waited: page.disconnectedReads,
  }).toEqual({
    steps: [
      ['done', 'beforeinput insertLineBreak', 'input insertLineBreak'],
      [
        'done',
        'beforeinput deleteContentBackward',
        'input deleteContentBackward',
      ],
    ],
    events: [
      'beforeinput insertLineBreak',
      'input insertLineBreak',
      'beforeinput deleteContentBackward',
      'input deleteContentBackward',
    ],
    text: '',
    waited: 1,
  })
})

test('a page that re-mounts its field inside a page action keeps the events of both fields in the step and the run', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  await useConnectedPage((page) => ({
    remount: async () => {
      page
        .field()
        .dispatchEvent(
          new InputEvent('input', {inputType: 'insertText', data: 'old'}),
        )
      page.remount({never: true})
      await Promise.resolve()
      page.connect()
      page
        .field()
        .dispatchEvent(
          new InputEvent('input', {inputType: 'insertText', data: 'new'}),
        )
    },
  }))
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}, {type: 'page', name: 'remount'}, {type: 'enter'}],
    out: device.out,
  })
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    steps: run.steps.map((step) => described(step.events)),
    events: described(run.events),
  }).toEqual({
    steps: [
      ['beforeinput insertLineBreak', 'input insertLineBreak'],
      ['input old', 'input new'],
      ['beforeinput insertLineBreak', 'input insertLineBreak'],
    ],
    events: [
      'beforeinput insertLineBreak',
      'input insertLineBreak',
      'input old',
      'input new',
      'beforeinput insertLineBreak',
      'input insertLineBreak',
    ],
  })
})

test('a page step that starts while the page is between disconnect and connect waits for the page to connect again', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const loads: unknown[] = []
  const page = await useConnectedPage(() => ({
    load: (args) => {
      loads.push(args)
    },
  }))
  page.beforeScript = (script) => {
    if (script.includes('.action(arguments[0]')) {
      page.beforeScript = () => {}
      page.remount()
    }
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'load', args: 'foo'}],
    out: device.out,
  })
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    loads,
    status: run.steps.map((step) => step.status),
    waited: page.disconnectedReads,
  }).toEqual({loads: ['foo'], status: ['done'], waited: 1})
})

test('a page that disconnects in a step and never connects again fails within 20 seconds, naming `connectJar`', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  let unmountedAt = 0
  device.onReturn = () => {
    page.edit('insertLineBreak', (text) => `${text}\n`)
    page.remount({never: true})
    unmountedAt = Date.now()
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}],
    out: device.out,
  }).then(
    () => {
      throw new Error('the step passed')
    },
    (error: Error) => ({error, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(30_000)
  const {error, at} = await ended
  expect({
    message: error.message.split('\n')[0],
    isPageException: error.cause instanceof PageExceptionError,
    withinBound: at - unmountedAt <= 1500 + 20_000,
  }).toEqual({
    message:
      "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
    isPageException: false,
    withinBound: true,
  })
})

/** Run one English `foo` compose step committed with Space on `page`, noting when it ended. */
function composeFoo(context: Parameters<typeof runOnSimulator>[0]) {
  return runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
    out: device.out,
  }).then(
    (run) => ({run, error: undefined, at: Date.now()}),
    (error: Error) => ({run: undefined, error, at: Date.now()}),
  )
}

test('an exception the page throws while a compose step waits for its input fails the step at once', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  let throwing = false
  const page = await useConnectedPage(undefined, () => {
    if (throwing) {
      throw new Error('getState failed')
    }
    return null
  })
  let committedAt = 0
  device.onKey = (name) => {
    page.edit('insertText', (text) => text + name)
    if (name === 'space') {
      throwing = true
      committedAt = Date.now()
    }
  }
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(30_000)
  const {error, at} = await ended
  expect({
    message: error?.message.split('\n')[0],
    elapsed: at - committedAt,
  }).toEqual({message: 'getState failed', elapsed: 0})
})

test('a page that disconnects while a compose step waits for its input and never connects again fails within 20 seconds, naming `connectJar`', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  let unmountedAt = 0
  device.onKey = (name) => {
    if (name === 'space') {
      page.remount({never: true})
      unmountedAt = Date.now()
      return
    }
    page.edit('insertText', (text) => text + name)
  }
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(60_000)
  const {error, at} = await ended
  expect({
    message: error?.message.split('\n')[0],
    withinBound: at - unmountedAt <= 20_000 + 500,
  }).toEqual({
    message:
      "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
    withinBound: true,
  })
})

test('a page that re-mounts its field as a compose step commits is waited for, and the step keeps its input', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  device.onKey = (name) => {
    page.edit('insertText', (text) => text + (name === 'space' ? ' ' : name))
    if (name === 'space') {
      page.remount()
    }
  }
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(30_000)
  const {run, error} = await ended
  expect({
    error,
    text: run?.text,
    steps: run?.steps.map((step) => [step.status, step.events.length]),
    waited: page.disconnectedReads,
  }).toEqual({
    error: undefined,
    text: 'foo ',
    steps: [['done', 8]],
    waited: 1,
  })
})

test('a page that re-mounts its field while the last read before the deadline is in flight is waited for, and the step keeps its input', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  const connect = page.connect
  let spaceAt: number | undefined
  page.connect = () => {
    connect()
    if (spaceAt !== undefined) {
      page.edit('insertText', (text) => `${text} `)
    }
  }
  device.onKey = (name) => {
    if (name !== 'space') {
      page.edit('insertText', (text) => text + name)
      return
    }
    spaceAt = Date.now()
    setTimeout(() => page.remount(), 4950)
  }
  const session = await device.remote()
  device.remote.mockResolvedValue({
    ...session,
    // The read that starts just before the deadline answers 200 ms later, after the page re-mounted.
    execute: async (script: unknown, ...args: unknown[]) => {
      const started = Date.now()
      const result = await session.execute(script, ...args)
      if (
        spaceAt !== undefined &&
        started - spaceAt >= 4850 &&
        started - spaceAt < 4950
      ) {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      return result
    },
  })
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(30_000)
  const {run, error} = await ended
  expect({error: error?.message.split('\n')[0], text: run?.text}).toEqual({
    error: undefined,
    text: 'foo ',
  })
})

// Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge. The whole point of the flag is
// that a run without it is the run main makes, so these two say what the flag does and does not change.

test('a session without THUMBJAR_IOS_DIAG or THUMBJAR_IOS_TAP writes no diagnostics and makes the same calls', async (context) => {
  device.keyboard = 'en-US'
  vi.stubEnv('THUMBJAR_IOS_DIAG', undefined)
  vi.stubEnv('THUMBJAR_IOS_TAP', undefined)
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  // The call's own artifact directory, named after this file's Vitest project, is all it wrote.
  expect(readdirSync(device.out)).toEqual(['unit'])
  // The session's calls up to the first key: the field is clicked once, and no screenshot is taken but
  // the one the cleanup takes at the end.
  expect(device.calls.slice(0, device.calls.indexOf('url') + 2)).toEqual([
    'updateSettings',
    'getSettings',
    'url',
    'click',
  ])
  expect(device.saveScreenshot.mock.calls.length).toEqual(1)
  // That click is the web one: sent from the webview context, with no screen rect read and neither
  // native way of sending a tap used.
  expect({
    tapContext: device.tapContext,
    rects: device.rects,
    nativeTaps: device.nativeTaps,
    actions: device.actions,
  }).toEqual({
    tapContext: 'WEBVIEW_1',
    rects: [],
    nativeTaps: [],
    actions: [],
  })
})

test('a session with THUMBJAR_IOS_DIAG=1 traces the first tap without changing what it taps', async (context) => {
  device.keyboard = 'en-US'
  vi.stubEnv('THUMBJAR_IOS_DIAG', '1')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const marks = readFileSync(join(device.out, 'timeline.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as {kind: string}).kind)
  expect(marks).toEqual([
    'session-open',
    'active-app',
    'safari-seen',
    'url-sent',
    'page-loaded',
    'page-trace',
    'page-trace',
    'first-tap',
    'tap-sent',
    'tap-returned',
    'page-events',
    'keyboard-up',
    'page-events',
    'page-events',
    'session-end',
  ])
  // The trace adds reads, never a tap: the same calls in the same order up to the first key.
  expect(device.calls.slice(0, device.calls.indexOf('url') + 2)).toEqual([
    'updateSettings',
    'getSettings',
    'url',
    'click',
  ])
  // The checkpoints around the web click, each with its screen and its native hierarchy. The keyboard came
  // up at once, so the traced wait took no checkpoint of its own and the fallback click never ran.
  expect(
    readdirSync(device.out)
      .filter((name) => name.startsWith('trace-'))
      .map((name) => name.split('-').slice(-3).join('-'))
      .sort(),
  ).toEqual([
    'after-web-click.png',
    'after-web-click.xml',
    'before-web-click.png',
    'before-web-click.xml',
  ])
  // Each checkpoint brackets the tap with the screen it is aimed at: the text view's rect, as
  // WebDriverAgent reports it, and the point at its centre the native arms tap and the page converts
  // into its own coordinates to say what is there.
  expect(
    readFileSync(join(device.out, 'focus-trace.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as {
            checkpoint: string
            textViewRect: unknown
            tapPoint: unknown
          },
      )
      .map(({checkpoint, textViewRect, tapPoint}) => ({
        checkpoint,
        textViewRect,
        tapPoint,
      })),
  ).toEqual([
    {
      checkpoint: 'before-web-click',
      textViewRect: {x: 8, y: 70, width: 386, height: 62},
      tapPoint: {x: 201, y: 101},
    },
    {
      checkpoint: 'after-web-click',
      textViewRect: {x: 8, y: 70, width: 386, height: 62},
      tapPoint: {x: 201, y: 101},
    },
  ])
})

// Scratch first-tap arms for the iOS ladder's rung 3: not for merge. Each arm below says what it sends,
// so a leg's result is read against the calls its arm made. See `./first-tap.ts`.

test('THUMBJAR_IOS_TAP=native-tap taps the text view rect centre natively instead of clicking the field', async (context) => {
  device.keyboard = 'en-US'
  vi.stubEnv('THUMBJAR_IOS_TAP', 'native-tap')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  // One `mobile: tap` where the web click was, at the centre of the rect WebDriverAgent reported for the
  // web view's text view, sent from the native context.
  expect({
    calls: device.calls.slice(0, device.calls.indexOf('url') + 2),
    tapContext: device.tapContext,
    rects: device.rects,
    nativeTaps: device.nativeTaps,
    actions: device.actions,
  }).toEqual({
    calls: ['updateSettings', 'getSettings', 'url', 'mobile: tap'],
    tapContext: 'NATIVE_APP',
    rects: ['(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]'],
    nativeTaps: [{x: 8 + 386 / 2, y: 70 + 62 / 2}],
    actions: [],
  })
})

test('THUMBJAR_IOS_TAP=actions presses and holds at that same point with W3C pointer actions', async (context) => {
  device.keyboard = 'en-US'
  vi.stubEnv('THUMBJAR_IOS_TAP', 'actions')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect({
    calls: device.calls.slice(0, device.calls.indexOf('url') + 2),
    tapContext: device.tapContext,
    rects: device.rects,
    nativeTaps: device.nativeTaps,
  }).toEqual({
    calls: ['updateSettings', 'getSettings', 'url', 'actions'],
    tapContext: 'NATIVE_APP',
    rects: ['(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]'],
    nativeTaps: [],
  })
  // One touch chain in one request: move to the point, press, hold, release, and no `releaseActions`
  // after it.
  expect(device.actions).toEqual([
    {
      type: 'pointer',
      parameters: {pointerType: 'touch'},
      actions: [
        {
          type: 'pointerMove',
          x: 8 + 386 / 2,
          y: 70 + 62 / 2,
          duration: 0,
          origin: 'viewport',
        },
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 100},
        {type: 'pointerUp', button: 0},
      ],
      skipRelease: true,
    },
  ])
})

test('THUMBJAR_IOS_TAP=click sends the web click the unset variable sends', async (context) => {
  device.keyboard = 'en-US'
  vi.stubEnv('THUMBJAR_IOS_TAP', 'click')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect({
    calls: device.calls.slice(0, device.calls.indexOf('url') + 2),
    tapContext: device.tapContext,
    rects: device.rects,
    nativeTaps: device.nativeTaps,
    actions: device.actions,
  }).toEqual({
    calls: ['updateSettings', 'getSettings', 'url', 'click'],
    tapContext: 'WEBVIEW_1',
    rects: [],
    nativeTaps: [],
    actions: [],
  })
})

test('THUMBJAR_IOS_TAP=no-tip closes Safari\u2019s tip, then sends the actions arm\u2019s own tap', async (context) => {
  device.keyboard = 'en-US'
  device.safariTip = true
  vi.stubEnv('THUMBJAR_IOS_TAP', 'no-tip')
  vi.stubEnv('THUMBJAR_IOS_UDID', 'CCCC3333-0000-0000-0000-000000000004')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect({
    // Apple's own switch for a build that must show no tip, written into Safari's defaults domain.
    commands: device.commands,
    // The tip was closed before the tap, by its own close button rather than the dismiss region, and
    // the later `dismissTips` found nothing left to close.
    dismissed: device.dismissed,
    // Then the `actions` tap, from the native context, at the centre of the text view's rect.
    calls: device.calls.slice(0, device.calls.indexOf('url') + 3),
    tapContext: device.tapContext,
    nativeTaps: device.nativeTaps,
  }).toEqual({
    commands: [
      '/usr/bin/xcrun simctl spawn CCCC3333-0000-0000-0000-000000000004 defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips -bool true',
    ],
    dismissed: [{tip: 'safari', afterTaps: 0}],
    calls: ['updateSettings', 'getSettings', 'url', 'click', 'actions'],
    tapContext: 'NATIVE_APP',
    nativeTaps: [],
  })
  // That tap is the `actions` arm's, item for item: the only difference between the arms is the close.
  expect(device.actions).toEqual([
    {
      type: 'pointer',
      parameters: {pointerType: 'touch'},
      actions: [
        {
          type: 'pointerMove',
          x: 8 + 386 / 2,
          y: 70 + 62 / 2,
          duration: 0,
          origin: 'viewport',
        },
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 100},
        {type: 'pointerUp', button: 0},
      ],
      skipRelease: true,
    },
  ])
})

test('THUMBJAR_IOS_TAP=no-tip taps nothing when no tip is up, and still sends the same tap', async (context) => {
  device.keyboard = 'en-US'
  device.safariTip = false
  vi.stubEnv('THUMBJAR_IOS_TAP', 'no-tip')
  vi.stubEnv('THUMBJAR_IOS_UDID', 'CCCC3333-0000-0000-0000-000000000004')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect({
    dismissed: device.dismissed,
    calls: device.calls.slice(0, device.calls.indexOf('url') + 2),
    actions: device.actions.length,
  }).toEqual({
    dismissed: [],
    calls: ['updateSettings', 'getSettings', 'url', 'actions'],
    actions: 1,
  })
})

test('THUMBJAR_IOS_TAP=no-tip sends its tap even when the `defaults write` failed', async (context) => {
  device.keyboard = 'en-US'
  device.safariTip = true
  device.execute.mockResolvedValue({
    status: 1,
    stdout: '',
    stderr: 'Could not write domain com.apple.mobilesafari',
  })
  vi.stubEnv('THUMBJAR_IOS_TAP', 'no-tip')
  vi.stubEnv('THUMBJAR_IOS_UDID', 'CCCC3333-0000-0000-0000-000000000004')
  vi.stubEnv('THUMBJAR_IOS_DIAG', '1')
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const taken = readFileSync(join(device.out, 'timeline.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as {kind: string; defaults?: string})
    .find((mark) => mark.kind === 'tip-taken-away')
  // The arm does not rest on the key, which Safari read before this process ran: what it rests on is the
  // close below, so the failure is written down and the leg still measures.
  expect({
    defaults: taken?.defaults,
    dismissed: device.dismissed,
    actions: device.actions.length,
  }).toEqual({
    defaults:
      '`defaults write com.apple.mobilesafari com.apple.TipKit.HideAllTips` exited with status 1: Could not write domain com.apple.mobilesafari',
    dismissed: [{tip: 'safari', afterTaps: 0}],
    actions: 1,
  })
})

test('THUMBJAR_IOS_TAP naming no arm fails before the session opens', async (context) => {
  device.keyboard = 'en-US'
  vi.stubEnv('THUMBJAR_IOS_TAP', 'idle-first')
  const {error} = await runSteps(context, [
    {type: 'compose', letters: 'foo', commit: 'space'},
  ]).then(
    (run) => ({run, error: undefined}),
    (error: Error) => ({run: undefined, error}),
  )
  expect(error?.message.split('\n')[0]).toEqual(
    "THUMBJAR_IOS_TAP is 'idle-first', which is no way of sending the first tap: click, native-tap, actions, no-tip",
  )
  expect(device.remote.mock.calls).toEqual([])
})
