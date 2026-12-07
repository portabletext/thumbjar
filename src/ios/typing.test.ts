import {mkdtempSync, writeFileSync} from 'node:fs'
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
import {KeyUnavailableError, walkKeyboard, type KeyMap} from '../key-map.ts'
import {connectJar} from '../page.ts'
import type {Json, PageEvent, Step} from '../steps.ts'
import {runSteps} from '../vitest/run-steps.ts'
import {summaryLines, testOutcome} from '../vitest/summary.ts'
import {verdictTest} from '../vitest/verdict.ts'
import {iosKeyboardWalk} from './key-map.ts'
import {dumped, simulator, type Page} from './simulator.test-support.ts'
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
  /** Replaces the Return key's default events and text when set. */
  onReturn: undefined as (() => void) | undefined,
  /** The events the page records when the keyboard's Delete key is tapped. */
  deleteEvents: [] as PageEvent[],
  /** Replaces the Delete key's default effect and events when set. */
  onDelete: undefined as (() => void) | undefined,
  /** Replaces the default effect and events of a tap on any other key when set. */
  onKey: undefined as ((name: string) => void) | undefined,
  keyboard: 'ja-JP',
  saveScreenshot: vi.fn(),
  /** The page's `window`, against which the driver's functions run. */
  window: {} as Record<string, unknown>,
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
        : key === 'thumbjarKeys'
          ? device.keyMap
          : undefined,
}))

vi.mock('./keys.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./keys.ts')>()),
  enabledKeyboards: () => Math.max(device.cycle.length, 1),
}))

vi.mock('../device/util.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../device/util.ts')>()),
  sleep: vi.fn(),
}))

vi.mock('webdriverio', () => ({remote: device.remote}))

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
  device.keyboard = 'ja-JP'
  device.window = {__thumbjar: {state: () => ({}), field: () => ({})}}
  device.outcomePolls = []
  device.onOutcomePoll = undefined
  device.deleteSession.mockReset()
  device.start = undefined
  device.cycle = []
  device.keys = undefined
  device.options = {}
  device.keyMap = undefined
  vi.stubGlobal('window', device.window)
  const element = (selector: unknown) => ({
    waitForExist: () => {},
    isExisting: device.candidate,
    click: () => {
      device.calls.push('click')
      if (typeof selector !== 'string' || !selector.includes('name ==')) {
        return
      }
      const name = JSON.parse(
        selector.slice(selector.lastIndexOf(' ') + 1),
      ) as string
      device.taps.push(name)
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
  // Each session opens on a keyboard of its own.
  device.remote.mockImplementation(() => {
    device.keys = undefined
    return Promise.resolve(session)
  })
  const session = {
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
    switchContext: () => {},
    url: () => {
      device.calls.push('url')
    },
    // A function and a page action's script run against the stubbed page `window`, as Safari runs them
    // against the page's. Other scripts read the page's state.
    execute: (script: unknown, ...args: unknown[]) =>
      script === 'mobile: source'
        ? keys().session.source()
        : script === 'mobile: tap'
          ? tapKeyboard(args[0] as {x: number; y: number})
          : typeof script === 'function'
            ? (script as (...args: unknown[]) => unknown)(...args)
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
                          selection: {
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
    $$: () => ({map: () => ['きょう']}),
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

/** Tap the simulated keyboard, and put what the tap typed into the page with its events. */
async function tapKeyboard({x, y}: {x: number; y: number}) {
  const {session, state} = keys()
  await session.tapAt(x, y)
  const typed = state.text
  state.text = ''
  if (typed) {
    device.text += typed
    device.events.push(
      {type: 'beforeinput', inputType: 'insertText', data: typed},
      {type: 'input', inputType: 'insertText', data: typed},
    )
  }
}

/** The map the walk makes of the simulated keyboard from `start`, its pages replaced by `extra`. */
async function walkedMap(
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
  const ios = simulatorUnsupportedNote(
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja-JP',
      steps,
      out: device.out,
    },
    false,
  )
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
    ios: simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps,
        out: device.out,
      },
      false,
    ),
    android: unsupportedNote(steps, 'en-US'),
  }).toEqual({
    ios: 'The iOS keyboard cannot drive step 2 (compose): iOS simulator supports lowercase a-z letter keys only',
    android:
      "Gboard cannot drive step 2 (compose): `letters` names keys by their lowercase letter, and 'F' depends on Gboard's Shift state, so use 'f'",
  })
})

test('runs cases with page steps on the simulator', () => {
  expect(
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps: [
          {type: 'page', name: 'load', args: 'foo'},
          {type: 'compose', letters: 'foo', commit: 'space'},
        ],
        out: device.out,
      },
      false,
    ),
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
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'ja-JP',
        steps,
        out: device.out,
      },
      false,
    )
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
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps: [{type: 'backspace', times}],
        out: device.out,
      },
      false,
    )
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
      // The keyboard's native reads go to the simulated keyboard, and what a tap types goes into the field.
      if (script === 'mobile: tap') {
        const {x, y} = args[0] as {x: number; y: number}
        const {session: keyboard, state} = keys()
        return keyboard.tapAt(x, y).then(() => {
          const typed = state.text
          state.text = ''
          if (typed) {
            page.edit('insertText', (text) => text + typed)
          }
        })
      }
      if (script === 'mobile: source') {
        return session.execute(script, ...args)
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

test('selects the keyboard by the layout its keys show, tapping the globe until it does', async (context) => {
  device.start = 'english-letters'
  device.cycle = ['english-letters', 'kana-letters', 'romaji-letters']
  device.candidate.mockReturnValue(true)
  await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })
  expect(device.keys!.state.taps).toEqual(['globe', 'globe'])
  expect(device.keys!.state.page).toEqual('romaji-letters')
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', '今日'])
})

test('fails before typing when the globe never shows the keyboard the project types on', async (context) => {
  device.keyboard = 'en-US'
  device.start = 'romaji-letters'
  device.cycle = ['romaji-letters', 'kana-letters']
  await expect(
    runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
      out: device.out,
    }),
  ).rejects.toThrow('iOS did not show the english keyboard after 2 globe taps')
  expect(device.taps).toEqual([])
})

test('a type step taps the keys the map routes to each character, returns to the letters and adds no commit', async (context) => {
  device.keyboard = 'en-US'
  const keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const run = await runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'type', text: 'A&€'}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
  expect(run.text).toEqual('A&€')
  // Each key by its label, as on Android: `more` reads `numbers` and then `letters`, Shift `symbols`.
  expect(run.steps[0]!.keys).toEqual([
    'shift',
    'A',
    'numbers',
    'ampersand',
    'symbols',
    '€',
    'letters',
  ])
  expect(device.taps).toEqual([])
  expect(device.keys!.state.page).toEqual('english-letters')
})

test('runs type steps when the key map is provided, and skips them without one', () => {
  const options = {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'type', text: 'Hello, World!'}] satisfies Step[],
    out: device.out,
  }
  expect(simulatorUnsupportedNote(options, true)).toEqual(undefined)
  expect(simulatorUnsupportedNote(options, false)).toEqual(
    'The iOS keyboard cannot drive step 1 (type): iOS simulator types `text` through the key map the global setup provides, and it provided none',
  )
})

test('skips a type step with letters on Japanese, as on Android, and runs one with digits and symbols', () => {
  const note = (text: string) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'ja-JP',
        steps: [{type: 'type', text}],
        out: device.out,
      },
      true,
    )
  expect({letters: note('kyou'), symbols: note('1+1=2')}).toEqual({
    letters:
      'The iOS keyboard cannot drive step 1 (type): Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
    symbols: undefined,
  })
})

test('a character the key map has no key for fails the call before a session opens', async (context) => {
  device.keyboard = 'en-US'
  device.keyMap = await walkedMap('english-letters', 'en-US', 'english')
  // A skip fails the test, so a step skipped as unsupported never passes as one that failed before a session.
  const skip = vi.fn((reason?: string | boolean) => {
    throw new Error(String(reason))
  })
  await expect(
    runSteps({...context, skip}, [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'type', text: 'a😀'},
    ]),
  ).rejects.toThrow(
    'The iOS keyboard has no key for "😀" on any page thumbjar can see.',
  )
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.remote.mock.calls).toEqual([])
})

test('a type step whose page is between disconnect and connect when it reads the field waits for the page to connect again', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const page = await useConnectedPage()
  page.beforeScript = (script) => {
    if (script.includes('beforeinput')) {
      page.beforeScript = () => {}
      page.remount()
    }
  }
  const ended = runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'type', text: '1'}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    status: run.steps.map((step) => step.status),
    keys: run.steps[0]!.keys,
    waited: page.disconnectedReads,
  }).toEqual({status: ['done'], keys: ['numbers', '1', 'letters'], waited: 1})
})

/** The Romaji pages read from the simulator, each trimmed to its keyboard, with uppercase reading 半角空白. */
const dumpedRomaji = {
  'romaji-letters': dumped['romaji-letters'],
  'romaji-uppercase': dumped['romaji-uppercase-halfwidth'],
  'romaji-numbers': dumped['romaji-numbers'],
  'romaji-symbols': dumped['romaji-symbols'],
}

/** Type `text` on Romaji through the map of `dumpedRomaji`, with the keyboard on `start`. */
async function typeOnRomaji(
  context: Parameters<typeof runOnSimulator>[0],
  text: string,
  start: Page,
  pages: Record<string, string>,
) {
  device.start = start
  device.options = {...device.options, extra: {...dumpedRomaji, ...pages}}
  const keyMap = await walkedMap(
    'romaji-letters',
    'ja-JP',
    'romaji',
    dumpedRomaji,
  )
  return runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja-JP',
      steps: [{type: 'type', text}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
}

test('a type step on Romaji types U+0020 with the space key reading 空白', async (context) => {
  const run = await typeOnRomaji(context, ' ', 'romaji-letters', {})
  expect(run.text).toEqual(' ')
  expect(device.keys!.state.taps).toEqual(['空白'])
})

test('a type step on Romaji types U+3000 with the space key reading 全角空白', async (context) => {
  // dump5 ja-JP event 2789: the tap on 全角空白 typed U+3000.
  const run = await typeOnRomaji(context, '\u3000', 'romaji-uppercase', {
    'romaji-uppercase': dumped['romaji-uppercase-fullwidth'],
  })
  expect(run.text).toEqual('\u3000')
  expect(device.keys!.state.taps).toEqual(['全角空白'])
})

test('a type step on Romaji fails for U+0020 with the space key reading 全角空白, and taps nothing', async (context) => {
  const error = await typeOnRomaji(context, ' ', 'romaji-uppercase', {
    'romaji-uppercase': dumped['romaji-uppercase-fullwidth'],
  }).catch((error: unknown) => error)
  expect((error as Error).cause).toBeInstanceOf(KeyUnavailableError)
  expect(((error as Error).cause as Error).message).toEqual(
    'The iOS keyboard cannot type " " now: its space key reads "全角空白".',
  )
  expect(device.keys!.state.taps).toEqual([])
})

test('a type step commits an open composition with 確定 before it taps the space key, and never taps 次候補', async (context) => {
  // A composition left open reads space as 次候補 and Return as 確定, as in dump5 ja-JP source 11.
  const session = await device.remote()
  device.remote.mockImplementationOnce(() => {
    device.keys = simulator('romaji-letters', {extra: dumpedRomaji})
    device.keys.state.composition = {text: '', shown: 0, marked: 0}
    return Promise.resolve(session)
  })
  const run = await typeOnRomaji(context, ' ', 'romaji-letters', {})
  expect(run.text).toEqual(' ')
  expect(device.keys!.state.taps).toEqual(['Return', '空白'])
})

test('a type step on English taps the space key and types exactly "a b", also after iOS renames it " "', async (context) => {
  // The map is walked while the space key reads `space`. iOS then reloads the keyboard and it reads " ", as from
  // dump5 en-US source 244 on.
  device.keyboard = 'en-US'
  const keyMap = await walkedMap('english-letters', 'en-US', 'english', {
    'english-letters': dumped['english-letters-space'],
    'english-uppercase': dumped['english-uppercase-reloaded'],
    'english-numbers': dumped['english-numbers-reloaded'],
    'english-symbols': dumped['english-symbols-reloaded'],
  })
  device.options = {
    extra: {
      'english-letters': dumped['english-letters-reloaded'],
      'english-uppercase': dumped['english-uppercase-reloaded'],
      'english-numbers': dumped['english-numbers-reloaded'],
      'english-symbols': dumped['english-symbols-reloaded'],
    },
  }
  const run = await runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'type', text: 'a b'}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
  expect(run.text).toEqual('a b')
  expect(device.keys!.state.taps).toEqual(['a', ' ', 'b'])
})

test('runs a type step with U+0020 on every keyboard and U+3000 on one that composes', () => {
  const note = (keyboard: string, text: string) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard,
        steps: [{type: 'type', text}],
        out: device.out,
      },
      true,
    )
  expect([note('en-US', ' 1 '), note('ja-JP', ' 1\u3000')]).toEqual([
    undefined,
    undefined,
  ])
})

test('a U+3000 on a keyboard that does not compose fails the call before a session opens', async (context) => {
  device.keyboard = 'en-US'
  device.keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const skip = vi.fn((reason?: string | boolean) => {
    throw new Error(String(reason))
  })
  await expect(
    runSteps({...context, skip}, [{type: 'type', text: 'a b\u3000'}]),
  ).rejects.toThrow(
    'The iOS keyboard has no key for "\u3000" on any page thumbjar can see.',
  )
  expect(device.remote.mock.calls).toEqual([])
})
