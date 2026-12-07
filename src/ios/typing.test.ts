import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {PageExceptionError} from '../device/cdp.ts'
import {sleep} from '../device/util.ts'
import {
  driverRuns,
  failedStepRecords,
  runOnDevice,
  slug,
  testArtifacts,
  thrownFault,
} from '../driver.ts'
import {walkKeyboard, type KeyMap} from '../key-map.ts'
import type {Json, PageEvent, Step} from '../steps.ts'
import {summaryLines, testOutcome} from '../vitest/summary.ts'
import {verdictTest} from '../vitest/verdict.ts'
import {iosKeyboardWalk} from './key-map.ts'
import {simulator, type Page} from './simulator.test-support.ts'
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
  keyboard: 'ja',
  saveScreenshot: vi.fn(),
  /** The page's `window`, against which the driver's functions run. */
  window: {} as Record<string, unknown>,
  /** When each poll of a page action's outcome ran, by `Date.now()`. */
  outcomePolls: [] as number[],
  onOutcomePoll: undefined as (() => void) | undefined,
  deleteSession: vi.fn(),
  /** The keyboard's page when the session opens, the letters of `keyboard` when unset. */
  start: undefined as Page | undefined,
  /** The keyboards the globe moves through. */
  cycle: [] as Page[],
  /** The simulated keyboard behind `mobile: source` and `mobile: tap`, made when the session first reads it. */
  keys: undefined as ReturnType<typeof simulator> | undefined,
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
  vi.stubEnv('THUMBJAR_OUT_DIR', mkdtempSync(join(tmpdir(), 'thumbjar-ios-')))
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
  device.keyboard = 'ja'
  device.window = {__state: () => ({}), __field: () => ({})}
  device.outcomePolls = []
  device.onOutcomePoll = undefined
  device.deleteSession.mockReset()
  device.start = undefined
  device.cycle = []
  device.keys = undefined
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
      (device.keyboard === 'ja' ? 'romaji-letters' : 'english-letters'),
    {cycle: device.cycle},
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

/** The map the walk makes of the simulated keyboard from `start`. */
async function walkedMap(start: Page, keyboard: string, layout: string) {
  const walked = await walkKeyboard(iosKeyboardWalk(simulator(start).session))
  return {...walked, keyboard, layout}
}

/** Run a page action's script against the stubbed page `window`, noting each poll of its outcome. */
function pageScript(script: string, args: unknown[]): unknown {
  if (!script.includes('__action')) {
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

/** Register `actions` the way `recordInput` does. */
function pageActions(
  actions: Record<string, (args: Json | undefined) => void | Promise<void>>,
) {
  device.window.__action = async (name: string, args?: Json) => {
    if (!Object.hasOwn(actions, name)) {
      throw safariError(new Error(`Unknown page action: ${name}`), '__action')
    }
    await actions[name]!(args)
  }
}

/** `error` with a stack as Safari writes it, which leaves out the name and message. */
function safariError<T extends Error>(error: T, at: string): T {
  error.stack = `${at}@http://localhost:8765/editor.html:1:1`
  return error
}

test('skips the whole case before opening a session when a later step is unsupported', async (context) => {
  device.keyboard = 'en'
  for (const step of [
    {type: 'compose', text: 'foo'},
    {type: 'compose', letters: 'foo', commit: 'none'},
    {type: 'compose', letters: 'F'},
    {type: 'compose', letters: 'foo', commit: {candidate: 'bar'}},
  ] satisfies Step[]) {
    const skip = vi.fn((reason?: string | boolean) => {
      throw new Error(String(reason))
    })
    await expect(
      runOnDevice(
        {...context, skip},
        {
          steps: [{type: 'compose', letters: 'foo', commit: 'space'}, step],
        },
      ),
    ).rejects.toThrow('step 2')
    expect(skip.mock.calls.length).toEqual(1)
  }
  expect(device.remote.mock.calls).toEqual([])
})

test('a missing Japanese candidate fails the step and skips later steps without tapping Space', async (context) => {
  await expect(
    runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja',
      steps: [
        {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        {type: 'compose', letters: 'foo'},
      ],
      out: process.env.THUMBJAR_OUT_DIR!,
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
    keyboard: 'ja',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
        keyboard: 'ja',
        steps: [
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        ],
        out: process.env.THUMBJAR_OUT_DIR!,
      },
    ).catch((error: Error) => error.cause),
  ).resolves.toEqual(reason)
  expect.soft(device.candidate.mock.calls).toEqual([[]])
  expect.soft(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

test('records page boundaries and taps each letter once in each compose step', async (context) => {
  device.keyboard = 'en'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'compose', letters: 'foo', commit: 'space'},
    ],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.dropped = true
  device.keyboard = 'en'
  await expect(
    runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en',
      steps: [
        {type: 'compose', letters: 'foo', commit: 'space'},
        {type: 'compose', letters: 'bar', commit: 'space'},
      ],
      out: process.env.THUMBJAR_OUT_DIR!,
    }).catch((error: Error) => error.message),
  ).resolves.toEqual(
    "condition not met\nSteps:\n  1. compose: failed (Error: condition not met), textAfter 'oospace', keys f o o space\n  2. compose: skipped (step 1 failed), textAfter None, keys none",
  )
  expect(device.taps).toEqual(['f', 'o', 'o', 'space'])
  expect(device.text).toEqual('oospace')
})

test('an iOS session fault before a typing tap ends faulted', async (context) => {
  device.keyboard = 'en'
  device.remote.mockRejectedValueOnce(new Error('session failed'))
  await expect(
    runOnDevice(context, {
      steps: [{type: 'compose', letters: 'foo'}],
    }),
  ).rejects.toThrow('session failed')
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.taps).toEqual([])
})

test('an iOS session turns on autocorrect and predictive text before typing', async (context) => {
  device.keyboard = 'en'
  await runOnDevice(context, {
    steps: [{type: 'compose', letters: 'foo'}],
  })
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

test('an iOS session that WebDriverAgent leaves with autocorrect off ends faulted before a typing tap', async (context) => {
  device.keyboard = 'en'
  device.appliesSettings = false
  await expect(
    runOnDevice(context, {
      steps: [{type: 'compose', letters: 'foo'}],
    }),
  ).rejects.toThrow(
    'WebDriverAgent did not apply the keyboard settings: keyboardAutocorrection is false, not true, keyboardPrediction is false, not true',
  )
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.calls).toEqual(['updateSettings', 'getSettings'])
})

test('an iOS fault after a typing tap ends inconclusive', async (context) => {
  await expect(
    runOnDevice(context, {
      steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    }),
  ).rejects.toThrow('did not offer the candidate')
  expect(driverRuns.at(-1)?.state).toEqual('inconclusive')
  expect(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

test("lists the page source, screenshot and result JSON of each of a test's calls", async (context) => {
  device.keyboard = 'en'
  for (const letters of ['foo', 'bar']) {
    await runOnDevice(context, {
      steps: [{type: 'compose', letters, commit: 'space'}],
    })
  }
  device.keyboard = 'ja'
  device.candidate.mockReturnValue(true)
  await runOnDevice(context, {
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
  })

  const name = slug(context.task.name)
  expect({
    artifacts: testArtifacts(context.task),
    records: failedStepRecords(driverRuns.at(-1)!),
  }).toEqual({
    artifacts: [
      `en-${name}.json`,
      `en-${name}.png`,
      `en-${name}.xml`,
      `ja-${name}.json`,
      `ja-${name}.png`,
      `ja-${name}.xml`,
    ],
    records: undefined,
  })
})

test('keeps the step records of a failed step for the verdict, and lists no screenshot that failed', async (context) => {
  device.saveScreenshot.mockRejectedValue(new Error('screenshot failed'))
  await expect(
    runOnDevice(context, {
      steps: [
        {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        {type: 'compose', letters: 'foo'},
      ],
    }),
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
    artifacts: [`ja-${name}.json`, `ja-${name}.xml`],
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
  device.keyboard = 'en'
  const options = {
    steps: [
      {type: 'compose' as const, letters: 'foo', commit: 'space' as const},
    ],
  }
  const timedOut = {...context, signal: controller.signal}
  const earlier = driverRuns.length
  const first = runOnDevice(timedOut, options)
  first.catch(() => {})
  await vi.waitFor(() => expect(openSession).toBeTypeOf('function'))
  const queued = runOnDevice(timedOut, options)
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
  device.keyboard = 'en'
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
    keyboard: 'en',
    steps: [
      {type: 'page', action: 'load', args: 'foo'},
      {type: 'compose', letters: 'bar', commit: 'space'},
      {type: 'page', action: 'reset'},
    ],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
  pageActions({})
  const error = await runOnDevice(context, {
    steps: [
      {type: 'page', action: 'missing', args: {offset: 1}},
      {type: 'compose', letters: 'foo', commit: 'space'},
    ],
  }).catch((thrown: Error) => thrown)

  expect({
    isPageException: (error as Error).cause instanceof PageExceptionError,
    message: (error as Error).message,
    run: driverRuns.at(-1),
    taps: device.taps,
  }).toEqual({
    isPageException: true,
    message: [
      'Uncaught in `window.__action("missing", {"offset":1})`: Error: Unknown page action: missing',
      '__action@http://localhost:8765/editor.html:1:1',
      'Steps:',
      '  1. page: failed (PageExceptionError: Uncaught in `window.__action("missing", {"offset":1})`: Error: Unknown page action: missing',
      "__action@http://localhost:8765/editor.html:1:1), textAfter '', keys none",
      '  2. compose: skipped (step 1 failed), textAfter None, keys none',
    ].join('\n'),
    run: {
      test: context.task.name,
      fails: false,
      state: 'page-exception',
      taps: [{keys: [], events: []}],
      pageException:
        'Uncaught in `window.__action("missing", {"offset":1})`: Error: Unknown page action: missing\n__action@http://localhost:8765/editor.html:1:1',
    },
    taps: [],
  })
})

test('a page action that throws fails its step with the page exception, its stack included', async (context) => {
  device.keyboard = 'en'
  pageActions({
    select: () => {
      throw safariError(new TypeError('no such offset'), 'select')
    },
  })
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'page', action: 'select'}],
    out: process.env.THUMBJAR_OUT_DIR!,
  }).catch((thrown: Error) => thrown)
  const description =
    'Uncaught in `window.__action("select", null)`: TypeError: no such offset\nselect@http://localhost:8765/editor.html:1:1'
  expect({
    cause: (error as Error).cause,
    message: (error as Error).message.split('\nSteps:')[0],
  }).toEqual({
    cause: new PageExceptionError(description),
    message: description,
  })
})

test('keeps a stack that already starts with the error, and describes a thrown non-Error by its string', async (context) => {
  device.keyboard = 'en'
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
  for (const action of ['node', 'value', 'hostile']) {
    messages.push(
      await runOnSimulator(context, {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en',
        steps: [{type: 'page', action}],
        out: process.env.THUMBJAR_OUT_DIR!,
      }).catch((thrown: Error) => (thrown.cause as Error).message),
    )
  }
  expect(messages).toEqual([
    'Uncaught in `window.__action("node", null)`: RangeError: too far\n    at node (editor.js:2:3)',
    'Uncaught in `window.__action("value", null)`: not an error',
    'Uncaught in `window.__action("hostile", null)`: no description',
  ])
})

test('a window.__action that throws synchronously fails its step with the page exception', async (context) => {
  device.keyboard = 'en'
  device.window.__action = () => {
    throw safariError(new TypeError('not ready'), '__action')
  }
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'page', action: 'load'}],
    out: process.env.THUMBJAR_OUT_DIR!,
  }).catch((thrown: Error) => thrown)
  expect((error as Error).cause).toEqual(
    new PageExceptionError(
      'Uncaught in `window.__action("load", null)`: TypeError: not ready\n__action@http://localhost:8765/editor.html:1:1',
    ),
  )
})

test('a page action whose outcome the page lost fails its step as navigation, as no page exception', async (context) => {
  device.keyboard = 'en'
  pageActions({
    navigate: async () => {
      // A new document holds none of the old one's globals.
      delete device.window.__thumbjarAction
      await new Promise<void>(() => {})
    },
  })
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'page', action: 'navigate'}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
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
    keyboard: 'en' as const,
    out: process.env.THUMBJAR_OUT_DIR!,
  }
  // The earlier call stops waiting on its action at the deadline, and the action keeps running in the page.
  const earlier = runOnSimulator(context, {
    ...options,
    steps: [{type: 'page', action: 'old'}],
  }).catch((thrown: Error) => thrown.message.split('\n')[0])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await earlier).toEqual(
    "page action 'old' did not settle within 10 seconds",
  )
  device.onOutcomePoll = () => settleOld()
  const later = runOnSimulator(context, {
    ...options,
    steps: [{type: 'page', action: 'new'}],
  }).catch((thrown: Error) => (thrown.cause as Error).message)
  await vi.advanceTimersByTimeAsync(1000)
  // Settled by the earlier action, the later step would have passed and polled no more.
  expect({message: await later, polls: device.outcomePolls.length}).toEqual({
    message: expect.stringMatching(
      /^Uncaught in `window\.__action\("new", null\)`: Error: new failed/,
    ),
    polls: 101 + 6,
  })
})

test('a page action that never settles fails its step naming the action after 10 seconds of polls 100 ms apart, as no page exception', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en'
  pageActions({hang: () => new Promise<void>(() => {})})
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'page', action: 'hang'}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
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
      keyboard: 'en',
      steps: [{type: 'page', action: 'hang'}],
      out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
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
  const ended = runOnDevice(
    {...context, signal: controller.signal},
    {steps: [{type: 'page', action: 'missing'}]},
  ).catch((thrown: Error) => thrown)
  await vi.waitFor(() => expect(releaseCleanup).toBeTypeOf('function'))
  controller.abort(reason)
  releaseCleanup()
  const error = (await ended) as Error

  const run = driverRuns.at(-1)!
  const pageException =
    'Uncaught in `window.__action("missing", null)`: ' +
    'Error: Unknown page action: missing\n__action@http://localhost:8765/editor.html:1:1'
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
    summary: `| 1 | ${run.test} | failed |  | Uncaught in 'window.__action("missing", null)': Error: Unknown page action: missing |`,
  })
})

test('an abort before the page step fails still ends the call aborted', async (context) => {
  device.keyboard = 'en'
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
  const ended = runOnDevice(
    {...context, signal: controller.signal},
    {steps: [{type: 'page', action: 'fail'}]},
  ).then(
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

test('runs cases with page steps on the simulator', () => {
  expect(
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en',
        steps: [
          {type: 'page', action: 'load', args: 'foo'},
          {type: 'compose', letters: 'foo', commit: 'space'},
        ],
        out: process.env.THUMBJAR_OUT_DIR!,
      },
      false,
    ),
  ).toEqual(undefined)
})

test('an enter step taps Return after an English word and records its boundary', async (context) => {
  device.keyboard = 'en'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'enter'},
    ],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
  // As in a single-line field, Return changes nothing and the page records nothing.
  device.returnEvents = []
  device.returnText = ''
  let tappedAt = 0
  device.onReturn = () => {
    tappedAt = Date.now()
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'enter'}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
  device.returnEvents = [
    {type: 'beforeinput', inputType: 'insertLineBreak', defaultPrevented: true},
  ]
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'enter'}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
    keyboard: 'ja',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ],
    out: process.env.THUMBJAR_OUT_DIR!,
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
    keyboard: 'ja',
    steps: [{type: 'compose', letters: 'kyou'}, {type: 'enter'}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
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
      keyboard: 'en',
      steps: [
        {type: 'enter'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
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
      keyboard: 'en',
      steps: [
        {type: 'enter'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: process.env.THUMBJAR_OUT_DIR!,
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
        keyboard: 'ja',
        steps,
        out: process.env.THUMBJAR_OUT_DIR!,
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
        keyboard: 'en',
        steps: [{type: 'backspace', times}],
        out: process.env.THUMBJAR_OUT_DIR!,
      },
      false,
    )
  expect([0, -1, 1.5, Infinity].map(note)).toEqual([
    'step 1 (backspace): `times` is 0, not a positive integer',
    'step 1 (backspace): `times` is -1, not a positive integer',
    'step 1 (backspace): `times` is 1.5, not a positive integer',
    'step 1 (backspace): `times` is Infinity, not a positive integer',
  ])
})

test('a backspace step with no times taps Delete once and records the removed character', async (context) => {
  device.keyboard = 'en'
  device.text = 'foo'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'backspace'}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
  device.text = 'foobar'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'backspace', times: 3}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
  device.text = 'foo'
  const tappedAt: number[] = []
  device.onDelete = () => {
    tappedAt.push(Date.now())
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'backspace', times: 2}],
    out: process.env.THUMBJAR_OUT_DIR!,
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
    keyboard: 'ja',
    steps: [{type: 'backspace'}],
    out: process.env.THUMBJAR_OUT_DIR!,
  })
  expect(device.taps).toEqual(['delete'])
  expect(
    run.steps.map(({type, status, keys}) => ({type, status, keys})),
  ).toEqual([{type: 'backspace', status: 'done', keys: ['delete']}])
})

test('aborting during a backspace step stops its settle at once with the abort reason, and taps nothing more', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en'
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
      keyboard: 'en',
      steps: [
        {type: 'backspace'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: process.env.THUMBJAR_OUT_DIR!,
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
  device.keyboard = 'en'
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
      keyboard: 'en',
      steps: [
        {type: 'backspace', times: 3},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: process.env.THUMBJAR_OUT_DIR!,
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

test('selects the keyboard by the layout its keys show, tapping the globe until it does', async (context) => {
  device.start = 'english-letters'
  device.cycle = ['english-letters', 'kana-letters', 'romaji-letters']
  device.candidate.mockReturnValue(true)
  await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: process.env.THUMBJAR_OUT_DIR!,
  })
  expect(device.keys!.state.taps).toEqual(['globe', 'globe'])
  expect(device.keys!.state.page).toEqual('romaji-letters')
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', '今日'])
})

test('fails before typing when the globe never shows the keyboard the project types on', async (context) => {
  device.keyboard = 'en'
  device.start = 'romaji-letters'
  device.cycle = ['romaji-letters', 'kana-letters']
  await expect(
    runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en',
      steps: [{type: 'compose', letters: 'foo'}],
      out: process.env.THUMBJAR_OUT_DIR!,
    }),
  ).rejects.toThrow('iOS did not show the english keyboard after 2 globe taps')
  expect(device.taps).toEqual([])
})

test('a compose step with text taps the keys the map routes to each character, then returns to the letters', async (context) => {
  device.keyboard = 'en'
  const keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const run = await runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en',
      steps: [{type: 'compose', text: 'A&€'}],
      out: process.env.THUMBJAR_OUT_DIR!,
    },
    undefined,
    undefined,
    keyMap,
  )
  expect(run.text).toEqual('A&€space')
  // Each key by its label, as on Android: `more` reads `numbers` and then `letters`, Shift `symbols`.
  expect(run.steps[0]!.keys).toEqual([
    'shift',
    'A',
    'numbers',
    'ampersand',
    'symbols',
    '€',
    'letters',
    'space',
  ])
  expect(device.keys!.state.page).toEqual('english-letters')
})

test('runs compose steps with text when the key map is provided, and skips them without one', () => {
  const options = {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en' as const,
    steps: [{type: 'compose', text: 'Hello, World!'}] satisfies Step[],
    out: process.env.THUMBJAR_OUT_DIR!,
  }
  expect(simulatorUnsupportedNote(options, true)).toEqual(undefined)
  expect(simulatorUnsupportedNote(options, false)).toEqual(
    'step 1 (compose): iOS simulator types `text` through the key map the global setup provides, and it provided none',
  )
})

test('a character the key map has no key for fails the call before a session opens', async (context) => {
  device.keyboard = 'en'
  device.keyMap = await walkedMap('english-letters', 'en-US', 'english')
  await expect(
    runOnDevice(context, {
      steps: [
        {type: 'compose', letters: 'foo'},
        {type: 'compose', text: 'a😀'},
      ],
    }),
  ).rejects.toThrow(
    'The iOS keyboard has no key for "😀" on any page thumbjar can see.',
  )
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.remote.mock.calls).toEqual([])
})
