import {spawnSync} from 'node:child_process'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import type {Bridge} from '../bridge.ts'
import {CaretCaseError} from '../caret.ts'
import {adb} from '../device/adb.ts'
import {PageExceptionError} from '../device/cdp.ts'
import {openedPageUrl} from '../device/page-url.ts'
import {RPCError, UiObject, Device} from '../device/u2.ts'
import {callDirectory, driverRuns, testArtifacts} from '../driver.ts'
import split from '../fixtures/ja-split.json' with {type: 'json'}
import {graphemeOffset} from '../graphemes.ts'
import {openJar} from '../open-jar.ts'
import {connectJar} from '../page.ts'
import {SESSION_FILE, writeSession} from '../session.ts'
import type {Json, PageEvent, ResolvedRunOptions} from '../steps.ts'
import {jar} from '../vitest/jar.ts'
import {FIELD_FOCUSED, FIELD_RECT, FOCUS_FIELD} from './field.ts'
import {packageKeys, packageNodes} from './hierarchy.ts'
import {
  FIELD_BOUNDARY,
  ensureLanguage,
  isJapanese,
  keyboardState,
  languageKey,
  openInChrome,
  openKeyboard,
  roleKey,
  runInChrome,
  type AttemptHooks,
  shifted,
  unexpectedDigit,
  withStepRecords,
} from './typing.ts'
import {prepareEnglishKeyboard} from './warmup.ts'

const FIELD_EXPRESSIONS = new Map([
  [FIELD_RECT, 'FIELD_RECT'],
  [FOCUS_FIELD, 'FOCUS_FIELD'],
  [FIELD_FOCUSED, 'FIELD_FOCUSED'],
  [FIELD_BOUNDARY, 'FIELD_BOUNDARY'],
])

const fake = vi.hoisted(() => ({
  window: undefined as (Window & typeof globalThis) | undefined,
  timeline: [] as string[],
  foreground: '',
  opened: (_opens: number) => {},
  opens: 0,
  pageModule: undefined as (() => void) | undefined,
  evaluating: (_expression: string) => {},
}))

vi.mock(import('../device/adb.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  adb: vi.fn((args: string[]) => {
    if (args.includes('input_method')) {
      return Promise.resolve(inputMethodDump())
    }
    if (args[1]?.startsWith('am start')) {
      fake.opens += 1
      fake.timeline.push('open')
      fake.opened(fake.opens)
    }
    return Promise.resolve('')
  }),
}))

vi.mock(import('../device/cdp.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  cdpEval: (expression: string) => {
    fake.timeline.push(`cdp ${FIELD_EXPRESSIONS.get(expression) ?? expression}`)
    fake.evaluating(expression)
    return Promise.resolve(fake.window!.eval(expression))
  },
}))

vi.mock(import('../device/util.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  sleep: (seconds: number) => {
    fake.timeline.push(`sleep ${seconds}`)
    const pageModule = fake.pageModule
    fake.pageModule = undefined
    pageModule?.()
    return Promise.resolve()
  },
  phase: (message: string) => {
    fake.timeline.push(`phase ${message}`)
  },
}))

beforeEach(() => {
  vi.mocked(adb).mockClear()
  fake.timeline = []
  fake.opens = 0
  fake.opened = () => {}
  fake.pageModule = undefined
  fake.evaluating = () => {}
  vi.unstubAllGlobals()
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-typing-'))
  onTestFinished(() => rmSync(out, {recursive: true, force: true}))
  options.out = out
  writePreparedLayout(out, 'en-US')
})

describe(unexpectedDigit.name, () => {
  test('a digit the inputs do not hold is found, ASCII or full width', () => {
    expect([
      unexpectedDigit('K7ou kyou ', 'kyoukyou'),
      unexpectedDigit('ｋ７', 'kyou'),
      unexpectedDigit('x7kyou ', 'x7kyou'),
      unexpectedDigit('今日今日', 'kyoukyou'),
      unexpectedDigit(null, 'kyou'),
    ]).toEqual(['7', '７', undefined, undefined, undefined])
  })
})

describe(isJapanese.name, () => {
  test('only the Japanese QWERTY dump reads as Japanese', () => {
    expect(
      [
        'en-keyboard.xml',
        'ja-banner.xml',
        'ja-next-language.xml',
        'ja-keyboard.xml',
      ].map((fixture) =>
        isJapanese(
          packageKeys(
            readFileSync(
              new URL(`../fixtures/${fixture}`, import.meta.url),
              'utf8',
            ),
            'com.google.android.inputmethod.latin',
          ).keys(),
        ),
      ),
    ).toEqual([false, false, false, true])
  })
})

describe('regional keyboard validation', () => {
  test.each([
    ['en', 'Keyboard "en" needs a region. Use en-US.'],
    ['en_US', 'Keyboard "en_US" must be a valid BCP-47 tag with a region.'],
  ])(
    'openKeyboard rejects %s before contacting the device',
    async (keyboard, message) => {
      const connect = vi.fn(() => Promise.reject(new Error('device contacted')))
      await expect(
        openKeyboard(
          'validation',
          {url: 'http://localhost:3000', keyboard, out: 'out'},
          connect,
          {},
        ),
      ).rejects.toThrow(message)
      expect(adb).not.toHaveBeenCalled()
      expect(connect).not.toHaveBeenCalled()
    },
  )

  test.each([
    ['en', 'Keyboard "en" needs a region. Use en-US.'],
    ['en_US', 'Keyboard "en_US" must be a valid BCP-47 tag with a region.'],
  ])(
    'ensureLanguage rejects %s before inspecting Gboard',
    async (keyboard, message) => {
      const dumpHierarchy = vi.fn(() =>
        Promise.reject(new Error('device inspected')),
      )
      await expect(
        ensureLanguage({dumpHierarchy} as unknown as Device, {
          keyboard,
          name: 'validation',
          out: 'out',
        }),
      ).rejects.toThrow(message)
      expect(dumpHierarchy).not.toHaveBeenCalled()
      expect(adb).not.toHaveBeenCalled()
    },
  )
})

test.each([
  {selected: '1', tag: 'ru-RU'},
  {selected: '2', tag: 'en-US'},
])(
  'checks a single enabled subtype with selected hash $selected without tapping',
  async ({selected, tag}) => {
    writePreparedLayout(options.out, 'ru-RU')
    const dump = readFileSync(
      new URL('../fixtures/probe-ru-letters.xml', import.meta.url),
      'utf8',
    ).replaceAll('android:id/input_method_nav_ime_switcher', 'hidden')
    const dumpHierarchy = vi.fn(() => {
      if (selected === '1') {
        expect(adb).toHaveBeenCalledWith(['shell', 'dumpsys', 'input_method'])
      }
      return Promise.resolve(dump)
    })
    const click = vi.fn()
    const swipe = vi.fn()
    const inputMethod = ['shell', 'dumpsys', 'input_method']
    await vi.mocked(adb).withImplementation(
      (args) =>
        Promise.resolve(
          args.includes('enabled_input_methods')
            ? 'com.google.android.inputmethod.latin/.LatinIME;1'
            : `mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@${selected}\nmSubtypeLanguageTag=${tag} mSubtypeHashCode=${selected}`,
        ),
      async () => {
        const result = ensureLanguage(
          {dumpHierarchy, click, swipe} as unknown as Device,
          {keyboard: 'ru-RU', name: 'check', out: options.out},
        )
        if (selected === '1') {
          expect((await result).has('Й')).toBe(true)
        } else {
          await expect(result).rejects.toThrow(
            "Setup did not leave the emulator on the project's language: wanted ru-RU (1), selected en-US (2).",
          )
          expect(dumpHierarchy).not.toHaveBeenCalled()
        }
        expect(adb).toHaveBeenCalledExactlyOnceWith(inputMethod)
      },
    )
    expect(click).not.toHaveBeenCalled()
    expect(swipe).not.toHaveBeenCalled()
  },
)

test('closes the new language banner on the selected subtype', async () => {
  writePreparedLayout(options.out, 'ja-JP')
  gboard.dump = readFileSync(
    new URL('../fixtures/ja-banner.xml', import.meta.url),
    'utf8',
  )
  gboard.tap = () => {
    gboard.dump = readFileSync(
      new URL('../fixtures/ja-keyboard.xml', import.meta.url),
      'utf8',
    )
  }
  vi.mocked(adb).mockResolvedValueOnce(
    'mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@1\nmSubtypeLanguageTag=ja-JP mSubtypeHashCode=1',
  )
  const keys = await ensureLanguage(await connectGboard(), {
    keyboard: 'ja-JP',
    name: 'banner',
    out: options.out,
  })
  expect(keys.has('k')).toBe(true)
  expect(fake.timeline.filter((line) => line.startsWith('tap '))).toHaveLength(
    1,
  )
})

describe(keyboardState.name, () => {
  test('the recorded dumps read as the English layout, the banner, the English layout and Japanese QWERTY', () => {
    expect(
      [
        'en-keyboard.xml',
        'ja-banner.xml',
        'ja-next-language.xml',
        'ja-keyboard.xml',
        'no-gboard.xml',
      ].map((fixture) => keyboardState(fixtureNodes(fixture))),
    ).toEqual(['other', 'banner', 'other', 'japanese-qwerty', 'partial'])
  })

  test('a recorded symbol page with a Greek grid letter is partial', () => {
    expect(keyboardState(fixtureNodes('probe-en-more-symbols.xml'))).toBe(
      'partial',
    )
  })

  test('a Russian letter page is whole and a redraw missing a grid letter is partial', () => {
    const nodes = fixtureNodes('probe-ru-letters.xml')
    expect(keyboardState(nodes)).toBe('other')
    expect(keyboardState(nodes.filter(({id}) => id !== 'key_pos_0_2'))).toBe(
      'partial',
    )
  })

  test('a Japanese dump taken mid-redraw, with its space key and hints but without every letter, is partial', () => {
    const nodes = fixtureNodes('ja-keyboard.xml').filter(
      (node) => node.label !== 'k',
    )

    expect(keyboardState(nodes)).toEqual('partial')
  })

  test('a layout whose space key is labelled in a third language is whole, by its id', () => {
    const nodes = fixtureNodes('en-keyboard.xml').map((node) =>
      node.id === 'key_pos_space' ? {...node, label: 'Пробел'} : node,
    )

    expect([
      keyboardState(nodes),
      keyboardState(nodes.filter((node) => node.id !== 'key_pos_space')),
    ]).toEqual(['other', 'partial'])
  })

  test('an English dump that lost a toolbar label is still the English layout, not a switch', () => {
    const nodes = fixtureNodes('en-keyboard.xml').filter(
      (node) => node.label !== 'Clipboard',
    )

    expect(keyboardState(nodes)).toEqual('other')
  })
})

describe(shifted.name, () => {
  test("reads Gboard's Shift state off its English letter keys: capitals at an empty field, where Gboard capitalises by itself", () => {
    const keys = fixtureKeys('en-keyboard.xml')
    const lowercase = new Map(
      [...keys].map(([label, center]) => [
        /^[A-Z]$/.test(label) ? label.toLowerCase() : label,
        center,
      ]),
    )
    const partial = new Map(keys)
    partial.delete('Q')

    expect([
      shifted(keys),
      shifted(lowercase),
      shifted(partial),
      shifted(fixtureKeys('en-symbols.xml')),
    ]).toEqual([true, false, undefined, undefined])
  })

  test('the Shift key is `key_pos_shift`, labelled `Shift enabled` while the letters show capitals', () => {
    expect(
      fixtureNodes('en-keyboard.xml').find(
        (node) => node.id === 'key_pos_shift',
      )?.label,
    ).toEqual('Shift enabled')
  })
})

describe(openInChrome.name, () => {
  test('the device shell hands Chrome the whole URL, query, fragment and all', async () => {
    await openInChrome(
      openedPageUrl('http://localhost:8765/editor.html?mode=a#field'),
    )

    expect(
      vi.mocked(adb).mock.calls.map(([args]) => deviceShellArguments(args)),
    ).toEqual([
      [
        'am',
        'start',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        'http://localhost:8765/editor.html?mode=a#field',
        'com.android.chrome',
      ],
    ])
  })
})

describe(runInChrome.name, () => {
  test('recovers after two stale Chrome button errors before tapping once', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadNamedTextareaPage()
    const device = await chromeButtonDevice([
      new RPCError(
        'Unknown RPC error: -32002 androidx.test.uiautomator.StaleObjectException: foo',
      ),
      new RPCError(
        'Unknown RPC error: -32001 androidx.test.uiautomator.StaleObjectException',
      ),
    ])

    await expect(
      runInChrome('stale', options, () => Promise.resolve(device)),
    ).rejects.toEqual(new Error('stop after the tap'))

    expect(
      fake.timeline.filter((entry) => entry.startsWith('chrome ')),
    ).toEqual([
      'chrome exist',
      'chrome waitForExists',
      'chrome objInfo',
      'chrome exist',
      'chrome waitForExists',
      'chrome objInfo',
      'chrome exist',
      'chrome waitForExists',
      'chrome objInfo',
      'chrome tap',
      'chrome exist',
      'chrome exist',
    ])
  })

  test('continues without another wait when the stale Chrome button is gone', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadNamedTextareaPage()
    const device = await chromeButtonDevice(
      [
        new RPCError(
          'Unknown RPC error: -32001 androidx.test.uiautomator.StaleObjectException',
        ),
      ],
      true,
    )

    await expect(
      runInChrome('gone', options, () => Promise.resolve(device)),
    ).rejects.toEqual(new Error('stop after the tap'))

    expect(
      fake.timeline.filter((entry) => entry.startsWith('chrome ')),
    ).toEqual([
      'chrome exist',
      'chrome waitForExists',
      'chrome objInfo',
      'chrome exist',
      'chrome exist',
      'chrome exist',
    ])
    expect(fake.timeline.filter((entry) => entry.startsWith('sleep '))).toEqual(
      ['sleep 4'],
    )
  })

  test('throws the original stale Chrome button error after two retries', async () => {
    const error = new RPCError(
      'Unknown RPC error: -32001 androidx.test.uiautomator.StaleObjectException: foo',
    )
    const device = await chromeButtonDevice([
      error,
      new RPCError(
        'Unknown RPC error: -32001 androidx.test.uiautomator.StaleObjectException: bar',
      ),
      new RPCError(
        'Unknown RPC error: -32001 androidx.test.uiautomator.StaleObjectException: baz',
      ),
    ])

    await expect(
      runInChrome('exhausted', options, () => Promise.resolve(device)),
    ).rejects.toBe(error)

    expect(
      fake.timeline.filter((entry) => entry.startsWith('chrome ')),
    ).toEqual([
      'chrome exist',
      'chrome waitForExists',
      'chrome objInfo',
      'chrome exist',
      'chrome waitForExists',
      'chrome objInfo',
      'chrome exist',
      'chrome waitForExists',
      'chrome objInfo',
      'chrome exist',
    ])
  })

  test.each([
    new RPCError('Unknown RPC error: -32001 android.os.RemoteException'),
    new Error(
      'Unknown RPC error: -32001 androidx.test.uiautomator.StaleObjectException',
    ),
  ])('throws other Chrome errors without retrying: %s', async (error) => {
    const device = await chromeButtonDevice([error])

    await expect(
      runInChrome('other-error', options, () => Promise.resolve(device)),
    ).rejects.toEqual(error)

    expect(
      fake.timeline.filter((entry) => entry.startsWith('chrome ')),
    ).toEqual(['chrome exist', 'chrome waitForExists', 'chrome objInfo'])
  })

  test('after Chrome reopens the page, the driver taps the field the page names', async () => {
    fake.foreground = 'com.google.android.apps.nexuslauncher'
    fake.opened = (opens) => {
      loadNamedTextareaPage()
      if (opens === 2) {
        fake.foreground = 'com.android.chrome'
      }
    }

    await expect(runInChrome('reopen', options, connectDevice)).rejects.toThrow(
      'stop after the tap',
    )

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'open',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'sleep 1',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp FIELD_RECT',
        'tap 110,60',
      ],
    )
  })

  test('the field tap starts at the WebView, excluding the bottom inset', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => {
      loadNamedTextareaPage()
      const page = fake.window!
      Object.defineProperty(page, 'devicePixelRatio', {value: 2.625})
      Object.defineProperty(page, 'innerHeight', {value: 786})
      Object.defineProperty(page, 'screen', {value: {height: 915}})
      page.document.querySelector('textarea')!.getBoundingClientRect = () =>
        new page.DOMRect(10, 85, 200, 30)
    }
    await expect(
      runInChrome('inset', options, () => connectDevice(webView(275))),
    ).rejects.toThrow('stop after the tap')
    expect(fake.timeline.filter((entry) => entry.startsWith('tap '))).toEqual([
      'tap 289,538',
    ])
  })

  test.each([
    [0, 30],
    [200, 0.5],
  ])(
    'refuses a %d by %d user field as a mistake in the case before tapping',
    async (width, height) => {
      fake.foreground = 'com.android.chrome'
      fake.opened = () => {
        loadNamedTextareaPage()
        const page = fake.window!
        page.document.querySelector('textarea')!.getBoundingClientRect = () =>
          new page.DOMRect(10, 20, width, height)
      }
      const error = await runInChrome('empty', options, connectDevice).catch(
        (thrown: unknown) => thrown,
      )
      expect({
        error,
        caseMistake: error instanceof CaretCaseError,
        taps: fake.timeline.filter((entry) => entry.startsWith('tap ')),
      }).toEqual({
        error: new CaretCaseError(
          'the field tap was refused: the field has no area to tap, so give it a size of at least one CSS pixel each way',
        ),
        caseMistake: true,
        taps: [],
      })
    },
  )

  test('refuses a missing WebView before tapping', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadNamedTextareaPage()
    const error = await runInChrome('missing', options, () =>
      connectDevice('<hierarchy/>'),
    ).catch((thrown: unknown) => thrown)
    expect({error, caseMistake: error instanceof CaretCaseError}).toEqual({
      error: new Error('the native hierarchy has no web view'),
      caseMistake: false,
    })
    expect(fake.timeline.filter((entry) => entry.startsWith('tap '))).toEqual(
      [],
    )
  })

  test('the field tap starts the viewport at pageLeft and pageTop less the scroll, not at the conflicting offsets, and applies the scale', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => {
      loadNamedTextareaPage()
      Object.defineProperty(fake.window, 'scrollX', {value: 3})
      Object.defineProperty(fake.window, 'scrollY', {value: 200})
      Object.defineProperty(fake.window, 'visualViewport', {
        value: {
          pageLeft: 13,
          pageTop: 220,
          offsetLeft: 90,
          offsetTop: 400,
          scale: 1.5,
        },
      })
    }
    await expect(
      runInChrome('zoom', options, () => connectDevice(webView(275, 5))),
    ).rejects.toThrow('stop after the tap')
    expect(fake.timeline).toContain('tap 155,335')
  })

  test('the field tap with no visual viewport starts the viewport at 0,0 at scale 1', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => {
      loadNamedTextareaPage()
      Object.defineProperty(fake.window, 'scrollY', {value: 200})
      Object.defineProperty(fake.window, 'visualViewport', {value: undefined})
    }
    await expect(
      runInChrome('plain', options, () => connectDevice(webView(275, 5))),
    ).rejects.toThrow('stop after the tap')
    expect(fake.timeline).toContain('tap 115,335')
  })

  test('after six checks that find no keyboard, the retap measures the field and dumps the hierarchy again, so a moved field and WebView give a different point', async () => {
    fake.foreground = 'com.android.chrome'
    const boxes = [
      [10, 20, 200, 80],
      [30, 50, 200, 80],
    ] as const
    fake.opened = () => {
      loadNamedTextareaPage()
      const page = fake.window!
      let reads = 0
      page.document.querySelector('textarea')!.getBoundingClientRect = () =>
        new page.DOMRect(...boxes[Math.min(reads++, boxes.length - 1)]!)
    }
    const tops = [275, 300]
    const device = await connectTappingDevice()
    Object.assign(device, {
      dumpHierarchy: () => Promise.resolve(webView(tops.shift() ?? 300)),
    })
    const adbImplementation = vi.mocked(adb).getMockImplementation()!
    let checks = 0
    await vi.mocked(adb).withImplementation(
      (args) => {
        if (!args.includes('input_method')) {
          return adbImplementation(args)
        }
        return ++checks <= 6
          ? Promise.resolve('mInputShown=false')
          : Promise.reject(new Error('stop after the retap'))
      },
      async () => {
        await expect(
          runInChrome('retap', options, () => Promise.resolve(device)),
        ).rejects.toThrow('stop after the retap')
      },
    )
    expect({
      taps: fake.timeline.filter((entry) => entry.startsWith('tap ')),
      sleeps: fake.timeline.filter((entry) => entry === 'sleep 1').length,
    }).toEqual({taps: ['tap 110,335', 'tap 130,390'], sleeps: 6})
  })

  test('while Chrome stays in front, the driver waits for the page once and taps its field', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadNamedTextareaPage()

    await expect(runInChrome('loaded', options, connectDevice)).rejects.toThrow(
      'stop after the tap',
    )

    expect(fake.timeline).toEqual([
      'phase adb reverse/forward set',
      'phase uiautomator2 up: fake (1080, 2400)',
      'open',
      'phase chrome launched',
      'sleep 4',
      "phase foreground: {'package': 'com.android.chrome', 'activity': 'Main', 'pid': 1}",
      'cdp document.readyState',
      'cdp typeof window.__thumbjar',
      'cdp location.href',
      'phase page loaded: https://example.test/textarea.html',
      "phase before field lookup: {'package': 'com.android.chrome', 'activity': 'Main', 'pid': 1}",
      'cdp FIELD_RECT',
      "phase field rect {'x': 110, 'y': 60, 'width': 200, 'height': 80, 'devicePixelRatio': 1, 'viewportLeft': 0, 'viewportTop': 0, 'scale': 1}, tapping 110,60 on 1080x2400",
      'tap 110,60',
    ])
  })

  test('a page ready on the twentieth check is typed into', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => {
      loadNamedTextareaPage()
      const pageModule = fake.pageModule!
      let sleeps = 0
      const runOnTwentiethSleep = () => {
        sleeps += 1
        if (sleeps === 20) {
          pageModule()
        } else {
          fake.pageModule = runOnTwentiethSleep
        }
      }
      fake.pageModule = runOnTwentiethSleep
    }

    await expect(runInChrome('late', options, connectDevice)).rejects.toThrow(
      'stop after the tap',
    )

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        ...Array.from({length: 19}, () => [
          'cdp document.readyState',
          'cdp typeof window.__thumbjar',
          'sleep 1',
        ]).flat(),
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'cdp FIELD_RECT',
        'tap 110,60',
      ],
    )
  })

  test('a page that connects late is tapped once it has connected', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadLateFieldPage(2)

    await expect(
      runInChrome('late-field', options, connectDevice),
    ).rejects.toThrow('stop after the tap')

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'sleep 1',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'sleep 1',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'cdp FIELD_RECT',
        'tap 110,60',
      ],
    )
  })

  test('a page that never connects fails after twenty checks, naming `connectJar`', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadLateFieldPage(Infinity)

    await expect(runInChrome('never', options, connectDevice)).rejects.toThrow(
      new Error(
        "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
      ),
    )

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        ...Array.from({length: 20}, () => [
          'cdp document.readyState',
          'cdp typeof window.__thumbjar',
          'sleep 1',
        ]).flat(),
      ],
    )
  })

  test('a navigation after the page was ready leaves the tap rect waiting for the new document to connect', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadNamedTextareaPage()
    let navigated = false
    fake.evaluating = (expression) => {
      if (expression === FIELD_RECT && !navigated) {
        navigated = true
        navigateToLateFieldPage(2)
      }
    }

    await expect(
      runInChrome('navigated', options, connectDevice),
    ).rejects.toThrow('stop after the tap')

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'cdp FIELD_RECT',
        'sleep 1',
        'cdp FIELD_RECT',
        'sleep 1',
        'cdp FIELD_RECT',
        'tap 110,60',
      ],
    )
  })

  test('a navigation after the reopened page was ready leaves the tap rect waiting for the new document to connect', async () => {
    fake.foreground = 'com.google.android.apps.nexuslauncher'
    fake.opened = (opens) => {
      loadNamedTextareaPage()
      if (opens === 2) {
        fake.foreground = 'com.android.chrome'
      }
    }
    let navigated = false
    fake.evaluating = (expression) => {
      if (expression === FIELD_RECT && !navigated) {
        navigated = true
        navigateToLateFieldPage(2)
      }
    }

    await expect(
      runInChrome('reopen-navigated', options, connectDevice),
    ).rejects.toThrow('stop after the tap')

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'open',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'sleep 1',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp FIELD_RECT',
        'sleep 1',
        'cdp FIELD_RECT',
        'sleep 1',
        'cdp FIELD_RECT',
        'tap 110,60',
      ],
    )
  })

  test('a page that reconnects after it was ready is tapped once it has connected again', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadLateFieldPage(1)
    fake.evaluating = (expression) => {
      if (expression === 'location.href') {
        reconnectField()
      }
    }

    await expect(
      runInChrome('rerendered', options, connectDevice),
    ).rejects.toThrow('stop after the tap')

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'sleep 1',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'cdp FIELD_RECT',
        'sleep 1',
        'cdp FIELD_RECT',
        'tap 110,60',
      ],
    )
  })

  test('a page that reconnects after the tap is focused once it has connected again', async () => {
    const adbImplementation = vi.mocked(adb).getMockImplementation()!
    vi.mocked(adb).mockImplementation((args) =>
      args.includes('input_method')
        ? Promise.reject(new Error('stop after the focus'))
        : adbImplementation(args),
    )
    onTestFinished(() => {
      vi.mocked(adb).mockImplementation(adbImplementation)
    })
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadLateFieldPage(1)
    fake.evaluating = (expression) => {
      if (expression === FOCUS_FIELD) {
        fake.evaluating = () => {}
        reconnectField()
      }
    }

    await expect(
      runInChrome('rerendered-after-tap', options, connectTappingDevice),
    ).rejects.toThrow('stop after the focus')

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'sleep 1',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'cdp FIELD_RECT',
        'tap 110,60',
        ...Array.from({length: 12}, () => [
          'cdp FIELD_FOCUSED',
          'sleep 0.25',
        ]).flat(),
        'cdp FOCUS_FIELD',
        'sleep 1',
        'cdp FOCUS_FIELD',
        'cdp FIELD_FOCUSED',
      ],
    )
    expect(fake.window!.document.activeElement).toEqual(
      fake.window!.document.querySelector('textarea'),
    )
  })

  test('a page that disconnects after it was ready and never connects again fails after twenty checks, naming `connectJar`', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadLateFieldPage(1)
    fake.evaluating = (expression) => {
      if (expression === 'location.href') {
        disconnects.get(fake.window!)!()
      }
    }

    await expect(
      runInChrome('disconnected', options, connectDevice),
    ).rejects.toThrow(
      new Error(
        "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
      ),
    )

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'sleep 1',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        ...Array.from({length: 20}, () => ['cdp FIELD_RECT', 'sleep 1']).flat(),
      ],
    )
  })

  test('an exception the page throws while the driver reads the field rect fails the attempt at once', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadNamedTextareaPage()
    fake.evaluating = (expression) => {
      if (expression === FIELD_RECT) {
        fake.window!.document.querySelector('textarea')!.getBoundingClientRect =
          () => {
            throw new Error('layout failed')
          }
      }
    }

    await expect(
      runInChrome('rect-throws', options, connectDevice),
    ).rejects.toThrow(new Error('layout failed'))

    expect(fake.timeline.filter((entry) => !entry.startsWith('phase'))).toEqual(
      [
        'open',
        'sleep 4',
        'cdp document.readyState',
        'cdp typeof window.__thumbjar',
        'cdp location.href',
        'cdp FIELD_RECT',
      ],
    )
  })

  test('returns the final page state after typing', async () => {
    useGboardTextarea(() => ({
      value: fake.window!.document.querySelector('textarea')!.value,
    }))
    const typed = await runInChrome(
      'state',
      {...options, steps: [{type: 'compose', letters: 'bar', commit: 'space'}]},
      connectGboard,
    )
    expect(typed).toEqual({
      text: 'bar',
      state: {value: 'bar'},
      selection: {anchor: 3, focus: 3},
      events: [
        {
          type: 'beforeinput',
          inputType: 'insertText',
          data: null,
          text: '',
          selection: {anchor: 0, focus: 0},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'insertText',
          data: null,
          text: 'b',
          selection: {anchor: 1, focus: 1},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'beforeinput',
          inputType: 'insertText',
          data: null,
          text: 'b',
          selection: {anchor: 1, focus: 1},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'insertText',
          data: null,
          text: 'ba',
          selection: {anchor: 2, focus: 2},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'beforeinput',
          inputType: 'insertText',
          data: null,
          text: 'ba',
          selection: {anchor: 2, focus: 2},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'insertText',
          data: null,
          text: 'bar',
          selection: {anchor: 3, focus: 3},
          isComposing: false,
          cancelable: false,
        },
      ],
      steps: [
        {
          type: 'compose',
          status: 'done',
          textAfter: 'bar',
          selectionAfter: {anchor: 3, focus: 3},
          focusedAfter: true,
          stateAfter: {value: 'bar'},
          keys: ['B', 'A', 'R', 'Space'],
          events: [
            {
              type: 'beforeinput',
              inputType: 'insertText',
              data: null,
              text: '',
              selection: {anchor: 0, focus: 0},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'insertText',
              data: null,
              text: 'b',
              selection: {anchor: 1, focus: 1},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'beforeinput',
              inputType: 'insertText',
              data: null,
              text: 'b',
              selection: {anchor: 1, focus: 1},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'insertText',
              data: null,
              text: 'ba',
              selection: {anchor: 2, focus: 2},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'beforeinput',
              inputType: 'insertText',
              data: null,
              text: 'ba',
              selection: {anchor: 2, focus: 2},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'insertText',
              data: null,
              text: 'bar',
              selection: {anchor: 3, focus: 3},
              isComposing: false,
              cancelable: false,
            },
          ],
        },
      ],
    })
  })

  test('the taps handed over list every key sent and the events the page recorded, when the page loses a letter', async () => {
    useGboardTextarea()
    let taps: unknown

    await runInChrome(
      'lost-letter',
      {...options, steps: [{type: 'compose', letters: 'foo', commit: 'space'}]},
      connectGboard,
      undefined,
      undefined,
      (handed) => {
        taps = handed
      },
    )

    expect(taps).toEqual([
      {
        keys: ['F', 'O', 'O', 'Space'],
        events: [
          {
            type: 'beforeinput',
            inputType: 'insertText',
            data: null,
            text: '',
            selection: {anchor: 0, focus: 0},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'insertText',
            data: null,
            text: 'f',
            selection: {anchor: 1, focus: 1},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'beforeinput',
            inputType: 'insertText',
            data: null,
            text: 'f',
            selection: {anchor: 1, focus: 1},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'insertText',
            data: null,
            text: 'fo',
            selection: {anchor: 2, focus: 2},
            isComposing: false,
            cancelable: false,
          },
        ],
      },
    ])
  })

  test('reads one boundary per step after the initial boundary', async () => {
    useGboardTextarea()

    await runInChrome(
      'tap-count',
      {...options, steps: [{type: 'compose', letters: 'foo', commit: 'space'}]},
      connectGboard,
    )

    expect({
      cdp: fake.timeline.filter((entry) => entry.startsWith('cdp ')).length,
      taps: fake.timeline.filter((entry) => entry.startsWith('tap ')).length,
    }).toEqual({cdp: 21, taps: 5})
  })
})

describe(roleKey.name, () => {
  test('finds Enter, Delete and Space by resource id when their labels are in a third language', () => {
    const russian: Record<string, string> = {
      key_pos_ime_action: 'Ввод',
      key_pos_del: 'Удалить',
      key_pos_space: 'Пробел',
    }
    const nodes = fixtureNodes('en-keyboard.xml').map((node) => ({
      ...node,
      label: russian[node.id] ?? node.label,
    }))

    expect(
      (['enter', 'delete', 'space'] as const).map(
        (role) => roleKey(nodes, role)?.label,
      ),
    ).toEqual(['Ввод', 'Удалить', 'Пробел'])
  })

  test('finds Enter and Delete by resource id on both layouts', () => {
    expect(
      ['en-keyboard.xml', 'ja-keyboard.xml'].map((fixture) => {
        const nodes = fixtureNodes(fixture)
        return [roleKey(nodes, 'enter'), roleKey(nodes, 'delete')]
      }),
    ).toEqual([
      [
        {label: 'Enter', id: 'key_pos_ime_action', center: [994, 2196]},
        {label: 'Delete', id: 'key_pos_del', center: [994, 2040]},
      ],
      [
        {label: 'Enter', id: 'key_pos_ime_action', center: [994, 2196]},
        {label: '削除', id: 'key_pos_del', center: [994, 2040]},
      ],
    ])
  })
})

describe(languageKey.name, () => {
  test("is Gboard's next-language key by its id on every layout that has one, whatever its label, and not the emoji key in its place", () => {
    const russian = fixtureNodes('ja-next-language.xml').map((node) =>
      node.id === 'key_pos_switch_to_next_language'
        ? {...node, label: 'Следующий язык'}
        : node,
    )

    expect(
      [
        russian,
        fixtureNodes('ja-next-language.xml'),
        fixtureNodes('ja-keyboard.xml'),
        fixtureNodes('en-keyboard.xml'),
      ].map((nodes) => languageKey(nodes)?.label),
    ).toEqual(['Следующий язык', 'Next language', '次の言語', undefined])
  })

  test("is not the candidate strip's question mark, which Gboard puts under the language key's id while composing", () => {
    expect(
      ['ja-strip-kana.xml', 'ja-strip-kanji.xml'].map(
        (fixture) => languageKey(fixtureNodes(fixture))?.label,
      ),
    ).toEqual([undefined, undefined])
  })
})

describe(graphemeOffset.name, () => {
  test('counts grapheme clusters, not UTF-16 code units', () => {
    expect([
      graphemeOffset('foo', 2),
      graphemeOffset('👍🏽foo', 4),
      graphemeOffset('👍🏽foo', 6),
      graphemeOffset('नमस्ते', 6),
    ]).toEqual([2, 1, 3, 3])
  })
})

describe(withStepRecords.name, () => {
  test('a step field that cannot be converted to text is shown as such, and the error stays the cause', () => {
    const tapFailed = new Error('tap failed')
    const unprintable = {
      toString: () => {
        throw new Error('toString failed')
      },
    }
    const throwingGetter = Object.defineProperty({}, 'text', {
      enumerable: true,
      get: () => {
        throw new Error('getter failed')
      },
    })

    const error = withStepRecords(tapFailed, [
      {
        type: unprintable,
        status: 'done',
        textAfter: 'foo',
        selectionAfter: null,
        events: [],
      },
      {
        type: 'enter',
        status: 'failed',
        reason: unprintable,
        textAfter: null,
        selectionAfter: null,
        events: [],
      },
      {
        type: 'backspace',
        status: 'skipped',
        reason: 'step 2 failed',
        textAfter: throwingGetter,
        selectionAfter: null,
        events: [],
      },
    ] as never)

    expect({
      message: error.message,
      isCause: error.cause === tapFailed,
    }).toEqual({
      message: [
        'tap failed',
        'Steps:',
        "  1. <thrown value that cannot be converted to text>: done, textAfter 'foo'",
        '  2. enter: failed (<thrown value that cannot be converted to text>), textAfter None',
        '  3. backspace: skipped (step 2 failed), textAfter <thrown value that cannot be converted to text>',
      ].join('\n'),
      isCause: true,
    })
  })
})

describe(runInChrome.name, () => {
  const adbImplementation = vi.mocked(adb).getMockImplementation()!

  async function timelineSession(keyboard: string) {
    const {out, url} = runOptions
    const file = join(out, SESSION_FILE)
    writeSession(file, {
      device: 'android',
      keyboard,
      out,
      pageUrl: url,
      keyMapFile: join(out, 'thumbjar-keys.json'),
    })
    vi.stubEnv('THUMBJAR_SESSION', file)
    const device: Device = await connectGboard()
    device.close = () => Promise.resolve()
    const connect = vi.spyOn(Device, 'connect').mockResolvedValue(device)
    onTestFinished(() => connect.mockRestore())
    return device
  }

  function timelineRows() {
    return readdirSync(runOptions.out, {recursive: true})
      .filter((file) => String(file).endsWith('timeline.jsonl'))
      .flatMap((file) =>
        readFileSync(join(runOptions.out, String(file)), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      )
  }

  beforeEach(() => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-run-'))
    runOptions.out = out
    writePreparedLayout(out, 'en-US')
    // Gboard shows once the field is tapped.
    vi.mocked(adb).mockImplementation((args) =>
      args.includes('input_method')
        ? Promise.resolve(inputMethodDump())
        : adbImplementation(args),
    )
    fake.foreground = 'com.android.chrome'
  })

  afterEach(() => {
    vi.mocked(adb).mockImplementation(adbImplementation)
    vi.unstubAllEnvs()
  })

  test.each([
    ['wrapcomposing', true],
    ['noop', false],
    ['decoration', false],
    ['partial', false],
    ['compositionend', false],
    ['toolbar only on the last read', false],
    ['row restored on the last read', false],
    ['unlabelled toolbar', true],
    ['unlabelled expand key', false],
    ['focus lost', false],
    ['reading changed', false],
    ['no start', false],
    ['wrong layout', false],
    ['no toolbar', false],
    ['focus lost during scan', false],
    ['reading changed during scan', false],
    ['compositionend during scan', false],
    ['only final page read focused', false],
  ] as const)('missing candidate: %s', async (scenario, ended) => {
    writePreparedLayout(runOptions.out, 'ja-JP')
    const fixture = (name: string) =>
      readFileSync(
        new URL(`../fixtures/ja-${name}.xml`, import.meta.url),
        'utf8',
      )
    const toolbar = fixture('wrapcomposing')
    let reads = 0
    let composing = false
    fake.opened = () => {
      loadGboardTextareaPage('', 'ja-keyboard.xml')
      const page = fake.window!
      const field = page.document.querySelector('textarea')!
      gboard.tap = (left) => {
        if (left === 110) {
          return
        }
        composing = true
        field.value = 'きょう'
        const fire = (type: string, data = '') =>
          field.dispatchEvent(new page.CompositionEvent(type, {data}))
        if (scenario === 'decoration') {
          for (const letter of 'ｋｙお') {
            fire('compositionstart')
            fire('compositionupdate', letter)
          }
          field.value = 'ｋｙおう'
        }
        if (scenario !== 'no start') {
          fire('compositionstart')
        }
        fire(
          'compositionupdate',
          scenario === 'decoration' ? 'う' : field.value,
        )
        if (scenario === 'compositionend') {
          fire('compositionend')
        }
        if (scenario === 'focus lost') {
          field.blur()
        }
        if (scenario === 'reading changed') {
          field.value = 'きょ'
        }
        gboard.dump = toolbar
        if (scenario === 'no toolbar') {
          gboard.dump = toolbar.replace(
            'key_pos_header_access_points_menu',
            'other',
          )
        }
        if (scenario === 'wrong layout') {
          gboard.dump = fixture('wrapcomposing').replaceAll(
            /あ|かな|変換|空白|確定|ABC|記号/g,
            'other',
          )
        }
        // The decoration dump is the same toolbar as `wrapcomposing`: the refusal comes from the
        // page events above, not from the dump.
        if (scenario === 'noop') {
          gboard.dump = fixture(scenario)
        }
        if (scenario === 'partial') {
          gboard.dump = toolbar.replace('content-desc="q"', 'content-desc=""')
        }
        if (scenario === 'unlabelled toolbar') {
          gboard.dump = toolbar.replace(
            /(key_pos_header_access_points_menu[^>]*content-desc=")[^"]+/,
            '$1',
          )
        }
        if (scenario === 'unlabelled expand key') {
          gboard.dump = toolbar
            .replace('key_pos_header_power_key', 'key_pos_show_more_candidates')
            .replace(
              /(key_pos_show_more_candidates[^>]*content-desc=")[^"]+/,
              '$1',
            )
        }
      }
    }
    const connect = async () => {
      const device: Device = await connectGboard()
      const dump = device.dumpHierarchy
      device.dumpHierarchy = () => {
        if (composing) {
          reads++
          const page = fake.window!
          const field = page.document.querySelector('textarea')!
          if (scenario === 'only final page read focused') {
            if (reads === 7) {
              field.focus()
            } else {
              field.blur()
            }
          }
          if (reads === 7) {
            if (scenario === 'focus lost during scan') {
              field.blur()
            }
            if (scenario === 'reading changed during scan') {
              field.value = 'きょ'
            }
            if (scenario === 'compositionend during scan') {
              field.dispatchEvent(new page.CompositionEvent('compositionend'))
            }
          }
          if (
            (scenario === 'toolbar only on the last read' && reads < 7) ||
            (scenario === 'row restored on the last read' && reads === 7)
          ) {
            return Promise.resolve(fixture('noop'))
          }
        }
        return dump()
      }
      return device
    }
    await expect(
      runInChrome(
        'conversion',
        {
          ...runOptions,
          keyboard: 'ja-JP',
          steps: [
            {type: 'compose', letters: 'k', commit: {candidate: '未掲載'}},
          ],
        },
        connect,
      ),
    ).rejects.toMatchObject(
      ended
        ? {
            name: 'ConversionRowGoneError',
            message: expect.stringMatching(/step 1.*未掲載.*きょう/),
          }
        : {
            name: 'Error',
            message: expect.stringContaining(
              'Gboard did not offer the candidate',
            ),
          },
    )
  })

  test.each([
    'wrap',
    'wrap with timeline',
    'insertbefore',
    'control-noop',
    'late candidate',
    'two pages',
    'unicode',
    'no page',
    'enter',
    'backspace',
    'stale model',
    'changed history',
    'wrong start text',
    'wrong input',
    'late row gone',
    'no transliteration',
    'page end',
    'late end',
    'extra start',
    'missing start',
    'missing input',
    'missing update',
    'wrong offset',
    'range',
    'ambiguous',
    'lost focus',
    'late text',
    'late relocation',
    'partial',
    'wrong layout',
    'row gone',
    'hidden history',
    'rewritten history',
    'other keyboard',
    'null update',
    'committed input',
    'disconnected',
  ])('composition split: %s', async (scenario) => {
    writePreparedLayout(
      runOptions.out,
      scenario === 'other keyboard' ? 'en-US' : 'ja-JP',
    )
    if (scenario === 'other keyboard') {
      // The emulator reports en-US while the fake still shows the Japanese layout of the recording.
      vi.mocked(adb).mockImplementation((args) =>
        args.includes('input_method')
          ? Promise.resolve(inputMethodDump().replace('ja-JP', 'en-US'))
          : adbImplementation(args),
      )
    }
    const fixture = (file: string) =>
      readFileSync(new URL(`../fixtures/ja-${file}`, import.meta.url), 'utf8')
    const source =
      scenario === 'insertbefore' || scenario === 'control-noop'
        ? scenario
        : 'wrap'
    const probe: Record<
      'after2' | 'after3' | 'composing4',
      {text: string; events: PageEvent[]}
    > = structuredClone({after2: split.after2, ...split[source]})
    const events: PageEvent[] = []
    const next = probe.composing4.events
    const start = next.find((event) => event.type === 'compositionstart')
    if (scenario === 'extra start') {
      next.push(start!)
    }
    if (scenario === 'wrong start text') {
      start!.text = 'other'
    }
    if (scenario === 'wrong input') {
      next.find((event) => event.type === 'input')!.data = 'え'
    }
    if (scenario === 'no transliteration') {
      probe.composing4.text = 'fooきょえ'
      for (const event of next) {
        if (event.data === 'う') {
          event.data = 'え'
        }
        if (event.text === 'fooきょう') {
          event.text = probe.composing4.text
        }
      }
    }
    if (scenario === 'wrong offset') {
      start!.selection = {anchor: 4, focus: 4}
    }
    if (scenario === 'null update') {
      next.find((event) => event.type === 'compositionupdate')!.data = null
    }
    if (scenario === 'committed input') {
      next.find((event) => event.type === 'input')!.isComposing = false
    }
    if (scenario === 'hidden history') {
      probe.after2.events = []
    }
    const prefix =
      scenario === 'unicode' ? '😀' : scenario === 'ambiguous' ? 'きょ' : ''
    if (prefix) {
      for (const snapshot of Object.values(probe)) {
        snapshot.text = prefix + snapshot.text
        for (const event of snapshot.events) {
          event.text = prefix + String(event.text)
          const selection = event.selection as {anchor: number; focus: number}
          selection.anchor += prefix.length
          selection.focus += prefix.length
        }
      }
    }
    let taps = 0
    let scans = 0
    fake.opened = () => {
      loadGboardTextareaPage(
        `${prefix}foo`,
        'ja-keyboard.xml',
        undefined,
        undefined,
        {
          edit: () => {
            field.value = probe.after3.text
            events.push(...probe.after3.events)
            if (scenario === 'rewritten history') {
              events[0] = {...events[0]!, text: 'rewritten'}
            }
            if (scenario === 'range') {
              field.setSelectionRange(3, 5)
            }
            if (scenario === 'page end') {
              events.push({type: 'compositionend'})
            }
          },
        },
        scenario === 'wrap with timeline',
      )
      const page = fake.window!
      const field = page.document.querySelector('textarea')!
      const connect = fake.pageModule!
      fake.pageModule = () => {
        connect()
        const bridge = (page as unknown as {__thumbjar: Bridge}).__thumbjar
        bridge.state = () => ({
          text:
            scenario === 'stale model' && scans >= 7 ? 'fooきょ' : field.value,
          events: structuredClone(events),
        })
      }
      gboard.tap = (left) => {
        if (left === 110) {
          return
        }
        taps++
        if (taps === 3) {
          field.value = probe.after2.text
          events.push(...probe.after2.events)
        } else if (
          taps === (scenario === 'enter' || scenario === 'backspace' ? 5 : 4)
        ) {
          field.value = probe.composing4.text
          events.push(
            ...next.filter(
              (event) =>
                scenario !== `missing ${event.type.replace('composition', '')}`,
            ),
          )
        } else if (taps === 5) {
          field.value = 'foo今日'
        }
      }
    }
    const connect = async () => {
      const device: Device = await connectGboard()
      const hierarchy = () => {
        if (taps < 4) {
          return gboard.dump
        }
        scans++
        const field = fake.window!.document.querySelector('textarea')!
        if (scans === 7) {
          if (scenario === 'late end') {
            events.push({type: 'compositionend'})
          }
          if (scenario === 'changed history') {
            events.splice(1, 1)
          }
          if (scenario === 'late text') {
            field.value += '!'
          }
          if (scenario === 'late relocation') {
            field.setSelectionRange(0, 0)
          }
          if (scenario === 'lost focus') {
            field.blur()
          }
          if (scenario === 'disconnected') {
            field.remove()
          }
          if (scenario === 'late candidate') {
            return fixture('noop.xml')
          }
        }
        if (scenario === 'control-noop') {
          return fixture('noop.xml')
        }
        if (
          scenario === 'row gone' ||
          (scenario === 'late row gone' && scans >= 7)
        ) {
          return fixture('wrapcomposing.xml')
        }
        const dump = fixture('split.xml')
        if (scenario === 'partial' && scans >= 7) {
          return dump.replace('content-desc="q"', 'content-desc=""')
        }
        if (scenario === 'wrong layout') {
          return dump.replaceAll(/あ|かな|変換|空白|確定|ABC|記号/g, 'other')
        }
        return dump
      }
      device.dumpHierarchy = () => Promise.resolve(hierarchy())
      return device
    }
    const edit = {type: 'page', name: 'edit'} as const
    const running = runInChrome(
      'split',
      {
        ...runOptions,
        keyboard: scenario === 'other keyboard' ? 'en-US' : 'ja-JP',
        steps: [
          {type: 'compose', letters: 'kyo', commit: 'none'},
          ...(scenario === 'no page' ? [] : [edit]),
          ...(scenario === 'two pages' ? [edit] : []),
          ...(scenario === 'enter' || scenario === 'backspace'
            ? [{type: scenario} as const]
            : []),
          {type: 'compose', letters: 'u', commit: {candidate: '今日'}},
          ...(scenario === 'wrap with timeline'
            ? [{type: 'enter'} as const]
            : []),
        ],
      },
      connect,
    )
    if (scenario === 'control-noop' || scenario === 'late candidate') {
      await expect(running).resolves.toMatchObject({text: 'foo今日'})
    } else if (
      [
        'wrap',
        'wrap with timeline',
        'insertbefore',
        'two pages',
        'unicode',
        'no transliteration',
      ].includes(scenario)
    ) {
      await expect(running).rejects.toMatchObject({
        name: 'CompositionSplitError',
        message: expect.stringMatching(/step .*今日.*きょ.*[うえ]/),
      })
      const artifact = JSON.parse(
        readFileSync(join(runOptions.out, 'split.json'), 'utf8'),
      ) as {records: Array<{events: PageEvent[]; status: string}>}
      expect(
        artifact.records.find((record) => record.status === 'failed')?.events,
      ).toEqual(next)
      if (scenario === 'wrap with timeline') {
        expect(artifact.records.map((record) => record.status)).toEqual([
          'done',
          'done',
          'failed',
          'skipped',
        ])
        expect(timelineRows().map((row) => [row.kind, row.step])).toEqual([
          ['baseline', 0],
          ['start', 1],
          ['boundary', 1],
          ['start', 2],
          ['boundary', 2],
          ['start', 3],
          ['failed', 3],
          ['complete', 3],
        ])
      }
    } else {
      await expect(running).rejects.toThrow(
        'Gboard did not offer the candidate',
      )
    }
  })

  test('Enter taps the action key and records the line break', async () => {
    fake.opened = () => loadGboardTextareaPage('foo', 'en-keyboard.xml')

    const run = await runInChrome(
      'enter',
      {...runOptions, steps: [{type: 'enter'}]},
      connectGboard,
    )

    expect({
      taps: fake.timeline.filter((entry) => entry.startsWith('tap')),
      run,
    }).toEqual({
      taps: ['tap 110,60', 'tap 994,2196'],
      run: {
        steps: [
          {
            type: 'enter',
            status: 'done',
            textAfter: 'foo\n',
            selectionAfter: {anchor: 4, focus: 4},
            focusedAfter: true,
            keys: ['Enter'],
            events: [
              {
                type: 'beforeinput',
                inputType: 'insertLineBreak',
                data: null,
                text: 'foo',
                selection: {anchor: 3, focus: 3},
                isComposing: false,
                cancelable: false,
              },
              {
                type: 'input',
                inputType: 'insertLineBreak',
                data: null,
                text: 'foo\n',
                selection: {anchor: 4, focus: 4},
                isComposing: false,
                cancelable: false,
              },
            ],
          },
        ],
        text: 'foo\n',
        selection: {anchor: 4, focus: 4},
        events: [
          {
            type: 'beforeinput',
            inputType: 'insertLineBreak',
            data: null,
            text: 'foo',
            selection: {anchor: 3, focus: 3},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'insertLineBreak',
            data: null,
            text: 'foo\n',
            selection: {anchor: 4, focus: 4},
            isComposing: false,
            cancelable: false,
          },
        ],
      },
    })
  })

  test('reads page state at the same boundary as text and carries it to the run', async () => {
    fake.opened = () => {
      loadGboardTextareaPage('foo', 'en-keyboard.xml', undefined, () => ({
        value: fake.window!.document.querySelector('textarea')!.value,
      }))
    }

    const run = await runInChrome(
      'enter',
      {...runOptions, steps: [{type: 'enter'}]},
      connectGboard,
    )

    expect({
      taps: fake.timeline.filter((entry) => entry.startsWith('tap')),
      run,
    }).toEqual({
      taps: ['tap 110,60', 'tap 994,2196'],
      run: {
        steps: [
          {
            type: 'enter',
            status: 'done',
            textAfter: 'foo\n',
            stateAfter: {value: 'foo\n'},
            selectionAfter: {anchor: 4, focus: 4},
            focusedAfter: true,
            keys: ['Enter'],
            events: [
              {
                type: 'beforeinput',
                inputType: 'insertLineBreak',
                data: null,
                text: 'foo',
                selection: {anchor: 3, focus: 3},
                isComposing: false,
                cancelable: false,
              },
              {
                type: 'input',
                inputType: 'insertLineBreak',
                data: null,
                text: 'foo\n',
                selection: {anchor: 4, focus: 4},
                isComposing: false,
                cancelable: false,
              },
            ],
          },
        ],
        text: 'foo\n',
        state: {value: 'foo\n'},
        selection: {anchor: 4, focus: 4},
        events: [
          {
            type: 'beforeinput',
            inputType: 'insertLineBreak',
            data: null,
            text: 'foo',
            selection: {anchor: 3, focus: 3},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'insertLineBreak',
            data: null,
            text: 'foo\n',
            selection: {anchor: 4, focus: 4},
            isComposing: false,
            cancelable: false,
          },
        ],
      },
    })
  })

  test('Backspace taps the Japanese delete key once per time and records the selection in grapheme clusters', async () => {
    writePreparedLayout(runOptions.out, 'ja-JP')
    fake.opened = () => loadGboardTextareaPage('👍🏽foo', 'ja-keyboard.xml')

    const run = await runInChrome(
      'backspace',
      {
        ...runOptions,
        keyboard: 'ja-JP',
        steps: [{type: 'backspace'}, {type: 'backspace', times: 2}],
      },
      connectGboard,
    )

    expect({
      taps: fake.timeline.filter((entry) => entry.startsWith('tap')),
      run,
    }).toEqual({
      taps: ['tap 110,60', 'tap 994,2040', 'tap 994,2040', 'tap 994,2040'],
      run: {
        steps: [
          {
            type: 'backspace',
            status: 'done',
            textAfter: '👍🏽fo',
            selectionAfter: {anchor: 3, focus: 3},
            focusedAfter: true,
            keys: ['削除'],
            events: [
              {
                type: 'beforeinput',
                inputType: 'deleteContentBackward',
                data: null,
                text: '👍🏽foo',
                selection: {anchor: 7, focus: 7},
                isComposing: false,
                cancelable: false,
              },
              {
                type: 'input',
                inputType: 'deleteContentBackward',
                data: null,
                text: '👍🏽fo',
                selection: {anchor: 6, focus: 6},
                isComposing: false,
                cancelable: false,
              },
            ],
          },
          {
            type: 'backspace',
            status: 'done',
            textAfter: '👍🏽',
            selectionAfter: {anchor: 1, focus: 1},
            focusedAfter: true,
            keys: ['削除', '削除'],
            events: [
              {
                type: 'beforeinput',
                inputType: 'deleteContentBackward',
                data: null,
                text: '👍🏽fo',
                selection: {anchor: 6, focus: 6},
                isComposing: false,
                cancelable: false,
              },
              {
                type: 'input',
                inputType: 'deleteContentBackward',
                data: null,
                text: '👍🏽f',
                selection: {anchor: 5, focus: 5},
                isComposing: false,
                cancelable: false,
              },
              {
                type: 'beforeinput',
                inputType: 'deleteContentBackward',
                data: null,
                text: '👍🏽f',
                selection: {anchor: 5, focus: 5},
                isComposing: false,
                cancelable: false,
              },
              {
                type: 'input',
                inputType: 'deleteContentBackward',
                data: null,
                text: '👍🏽',
                selection: {anchor: 4, focus: 4},
                isComposing: false,
                cancelable: false,
              },
            ],
          },
        ],
        text: '👍🏽',
        selection: {anchor: 1, focus: 1},
        events: [
          {
            type: 'beforeinput',
            inputType: 'deleteContentBackward',
            data: null,
            text: '👍🏽foo',
            selection: {anchor: 7, focus: 7},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'deleteContentBackward',
            data: null,
            text: '👍🏽fo',
            selection: {anchor: 6, focus: 6},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'beforeinput',
            inputType: 'deleteContentBackward',
            data: null,
            text: '👍🏽fo',
            selection: {anchor: 6, focus: 6},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'deleteContentBackward',
            data: null,
            text: '👍🏽f',
            selection: {anchor: 5, focus: 5},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'beforeinput',
            inputType: 'deleteContentBackward',
            data: null,
            text: '👍🏽f',
            selection: {anchor: 5, focus: 5},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'deleteContentBackward',
            data: null,
            text: '👍🏽',
            selection: {anchor: 4, focus: 4},
            isComposing: false,
            cancelable: false,
          },
        ],
      },
    })
  })

  test("`letters: 'k'` taps the K key whether Gboard labels it with a capital or not", async () => {
    const taps: Record<string, string[]> = {}
    for (const [layout, keyboard, fixture, editDump] of [
      ['en capitals', 'en-US', 'en-keyboard.xml', undefined],
      [
        'en lowercase',
        'en-US',
        'en-keyboard.xml',
        (xml: string) =>
          xml.replace(
            /content-desc="([A-Z])"/g,
            (_label, letter: string) =>
              `content-desc="${letter.toLowerCase()}"`,
          ),
      ],
      ['ja lowercase', 'ja-JP', 'ja-keyboard.xml', undefined],
    ] as const) {
      fake.timeline = []
      fake.opened = () => loadGboardTextareaPage('foo', fixture, editDump)
      writePreparedLayout(runOptions.out, keyboard)
      await runInChrome(
        layout,
        {
          ...runOptions,
          keyboard,
          steps: [{type: 'compose', letters: 'k', commit: 'none'}],
        },
        connectGboard,
      )
      taps[layout] = fake.timeline.filter((entry) => entry.startsWith('tap'))
    }

    expect(taps).toEqual({
      'en capitals': ['tap 110,60', 'tap 860,1885'],
      'en lowercase': ['tap 110,60', 'tap 860,1885'],
      'ja lowercase': ['tap 110,60', 'tap 807,1885'],
    })
  })

  test('Enter, Delete and Space are tapped by resource id when Gboard labels them in a third language', async () => {
    fake.opened = () =>
      loadGboardTextareaPage('foo', 'en-keyboard.xml', (xml) =>
        relabel(xml, {
          key_pos_ime_action: 'Ввод',
          key_pos_del: 'Удалить',
          key_pos_space: 'Пробел',
        }),
      )

    const run = await runInChrome(
      'russian-labels',
      {
        ...runOptions,
        steps: [
          {type: 'enter'},
          {type: 'backspace'},
          {type: 'compose', letters: 'k', commit: 'space'},
        ],
      },
      connectGboard,
    )

    expect(run.steps.map((step) => step.keys)).toEqual([
      ['Ввод'],
      ['Удалить'],
      ['K', 'Пробел'],
    ])
  })

  test('Shift is tapped by resource id when Gboard labels it in a third language', async () => {
    // Russian Gboard labels its Shift key `Shift` too, so `Регистр` stands for any other label. The recorded
    // dump shows capitals, so a lowercase letter takes a Shift tap, after which Gboard shows lowercase.
    fake.opened = () => {
      loadGboardTextareaPage('foo', 'en-keyboard.xml', (xml) =>
        relabel(xml, {key_pos_shift: 'Регистр'}),
      )
      const shift = packageNodes(
        gboard.dump,
        'com.google.android.inputmethod.latin',
      ).find((node) => node.id === 'key_pos_shift')!
      const tapKey = gboard.tap
      gboard.tap = (x, y) => {
        if (x === shift.center[0] && y === shift.center[1]) {
          gboard.dump = gboard.dump.replace(
            /content-desc="([A-Z])"/g,
            (_label, letter: string) =>
              `content-desc="${letter.toLowerCase()}"`,
          )
        }
        tapKey(x, y)
      }
    }

    const run = await runInChrome(
      'russian-shift',
      {
        ...runOptions,
        steps: [{type: 'type', text: 'k'}],
      },
      connectGboard,
    )

    expect(run.steps[0]!.keys).toEqual(['Регистр', 'k'])
  })

  test('a case with no steps returns the text and selection of the boundary read after the field is focused', async () => {
    fake.opened = () => loadGboardTextareaPage('foo', 'en-keyboard.xml')

    expect(
      await runInChrome('no-steps', {...runOptions, steps: []}, connectGboard),
    ).toEqual({
      steps: [],
      text: 'foo',
      selection: {anchor: 3, focus: 3},
      events: [],
    })
  })

  test('an event the page records before the first step is in no step record and not in the run', async () => {
    fake.opened = () => loadGboardTextareaPage('foo', 'en-keyboard.xml')
    fake.evaluating = (expression) => {
      if (expression === FOCUS_FIELD) {
        gboard.inputFromPage('focused')
      }
    }

    const run = await runInChrome(
      'pre-events',
      {...runOptions, steps: [{type: 'enter'}]},
      connectGboard,
    )

    expect(run).toEqual({
      steps: [
        {
          type: 'enter',
          status: 'done',
          textAfter: 'foo\n',
          selectionAfter: {anchor: 4, focus: 4},
          focusedAfter: true,
          keys: ['Enter'],
          events: [
            {
              type: 'beforeinput',
              inputType: 'insertLineBreak',
              data: null,
              text: 'foo',
              selection: {anchor: 3, focus: 3},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'insertLineBreak',
              data: null,
              text: 'foo\n',
              selection: {anchor: 4, focus: 4},
              isComposing: false,
              cancelable: false,
            },
          ],
        },
      ],
      text: 'foo\n',
      selection: {anchor: 4, focus: 4},
      events: [
        {
          type: 'beforeinput',
          inputType: 'insertLineBreak',
          data: null,
          text: 'foo',
          selection: {anchor: 3, focus: 3},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'insertLineBreak',
          data: null,
          text: 'foo\n',
          selection: {anchor: 4, focus: 4},
          isComposing: false,
          cancelable: false,
        },
      ],
    })
  })

  test("an event the page records as the driver reads it after a step is in that step's record, and in the run once", async () => {
    fake.opened = () => loadGboardTextareaPage('foo', 'en-keyboard.xml')
    let reads = 0
    fake.evaluating = (expression) => {
      if (expression.includes('window.__thumbjar?.selection()')) {
        reads += 1
        gboard.inputFromPage(`read ${reads}`)
      }
    }

    const run = await runInChrome(
      'late-events',
      {
        ...runOptions,
        steps: [{type: 'backspace'}, {type: 'enter'}],
      },
      connectGboard,
    )

    expect(run).toEqual({
      steps: [
        {
          type: 'backspace',
          status: 'done',
          textAfter: 'fo',
          selectionAfter: {anchor: 2, focus: 2},
          focusedAfter: true,
          keys: ['Delete'],
          events: [
            {
              type: 'beforeinput',
              inputType: 'deleteContentBackward',
              data: null,
              text: 'foo',
              selection: {anchor: 3, focus: 3},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'deleteContentBackward',
              data: null,
              text: 'fo',
              selection: {anchor: 2, focus: 2},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'insertText',
              data: 'read 2',
              text: 'fo',
              selection: {anchor: 2, focus: 2},
              isComposing: false,
              cancelable: false,
            },
          ],
        },
        {
          type: 'enter',
          status: 'done',
          textAfter: 'fo\n',
          selectionAfter: {anchor: 3, focus: 3},
          focusedAfter: true,
          keys: ['Enter'],
          events: [
            {
              type: 'beforeinput',
              inputType: 'insertLineBreak',
              data: null,
              text: 'fo',
              selection: {anchor: 2, focus: 2},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'insertLineBreak',
              data: null,
              text: 'fo\n',
              selection: {anchor: 3, focus: 3},
              isComposing: false,
              cancelable: false,
            },
            {
              type: 'input',
              inputType: 'insertText',
              data: 'read 3',
              text: 'fo\n',
              selection: {anchor: 3, focus: 3},
              isComposing: false,
              cancelable: false,
            },
          ],
        },
      ],
      text: 'fo\n',
      selection: {anchor: 3, focus: 3},
      events: [
        {
          type: 'beforeinput',
          inputType: 'deleteContentBackward',
          data: null,
          text: 'foo',
          selection: {anchor: 3, focus: 3},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'deleteContentBackward',
          data: null,
          text: 'fo',
          selection: {anchor: 2, focus: 2},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'insertText',
          data: 'read 2',
          text: 'fo',
          selection: {anchor: 2, focus: 2},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'beforeinput',
          inputType: 'insertLineBreak',
          data: null,
          text: 'fo',
          selection: {anchor: 2, focus: 2},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'insertLineBreak',
          data: null,
          text: 'fo\n',
          selection: {anchor: 3, focus: 3},
          isComposing: false,
          cancelable: false,
        },
        {
          type: 'input',
          inputType: 'insertText',
          data: 'read 3',
          text: 'fo\n',
          selection: {anchor: 3, focus: 3},
          isComposing: false,
          cancelable: false,
        },
      ],
    })
  })

  test('a page that re-mounts its field after an input is waited for, and its events before and after stay in order in the steps and the run', async () => {
    fake.opened = () => loadGboardTextareaPage('foo', 'en-keyboard.xml')
    let boundaries = 0
    fake.evaluating = (expression) => {
      if (expression === FIELD_BOUNDARY) {
        boundaries += 1
        // The page re-renders its editor after the first step's input, as the driver reads it.
        if (boundaries === 2) {
          gboard.inputFromPage('before')
          remountGboardField()
        }
      }
    }

    const run = await runInChrome(
      'remount-after-input',
      {...runOptions, steps: [{type: 'enter'}, {type: 'backspace'}]},
      connectGboard,
    )

    const types = (events: PageEvent[]) =>
      events.map((event) => `${event.type} ${event.inputType}`)
    expect({
      steps: run.steps.map((step) => [step.status, ...types(step.events)]),
      events: types(run.events),
      text: run.text,
      waited: fake.timeline.filter(
        (entry) => entry === 'cdp FIELD_BOUNDARY' || entry === 'sleep 1',
      ).length,
    }).toEqual({
      steps: [
        [
          'done',
          'beforeinput insertLineBreak',
          'input insertLineBreak',
          'input insertText',
        ],
        [
          'done',
          'beforeinput deleteContentBackward',
          'input deleteContentBackward',
        ],
      ],
      events: [
        'beforeinput insertLineBreak',
        'input insertLineBreak',
        'input insertText',
        'beforeinput deleteContentBackward',
        'input deleteContentBackward',
      ],
      text: 'foo',
      waited: 5,
    })
  })

  test.each([false, true])(
    'Android zero-step timeline enabled=%s',
    async (timeline) => {
      fake.opened = () =>
        loadGboardTextareaPage(
          '今日',
          'en-keyboard.xml',
          undefined,
          undefined,
          undefined,
          timeline,
        )
      await timelineSession('en-US')
      await openJar({name: 'baseline'}).steps([]).run()
      const files = readdirSync(runOptions.out, {recursive: true}).filter(
        (file) => String(file).endsWith('timeline.jsonl'),
      )
      expect(files).toHaveLength(timeline ? 1 : 0)
      expect(timelineRows().map((row) => row.kind)).toEqual(
        timeline ? ['baseline', 'complete'] : [],
      )
    },
  )

  test('Android saves the timeline before the next action and before fault diagnostics', async (context) => {
    writePreparedLayout(runOptions.out, 'ja-JP')
    let prefix: ReturnType<typeof timelineRows> = []
    const error = new PageExceptionError('Editor state did not settle')
    const later = vi.fn(() => {
      throw new Error('late getter')
    })
    const toJSON = vi.fn(() => ({}))
    const state = {}
    const fail = vi.fn(() => {
      prefix = timelineRows()
      const field = document.querySelector('textarea')!
      field.dispatchEvent(new CompositionEvent('compositionend'))
      Object.defineProperty(state, 'toJSON', {value: toJSON})
      throw error
    })
    fake.opened = () => {
      loadGboardTextareaPage(
        '',
        'ja-keyboard.xml',
        undefined,
        () => (fail.mock.calls.length ? later() : state),
        {
          input: () => {
            field.value = '今日'
            const input = listeners.mock.calls.find(
              ([type]) => type === 'input',
            )![1] as EventListener
            input({isTrusted: true} as Event)
          },
          fail,
        },
        true,
        () => (fail.mock.calls.length ? later() : ''),
      )
      const field = fake.window!.document.querySelector('textarea')!
      const listeners = vi.spyOn(field, 'addEventListener')
    }
    const blocked = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const device = await timelineSession('ja-JP')
    const dump = device.dumpHierarchy
    device.dumpHierarchy = async () => {
      if (!fail.mock.calls.length) {
        return dump()
      }
      blocked.resolve()
      await release.promise
      return dump()
    }
    const result = jar(context)
      .page('input')
      .page('fail')
      .run()
      .catch((fault: Error) => fault)
    await Promise.race([blocked.promise, result])
    try {
      expect(
        prefix
          .filter((row) => row.kind === 'boundary')
          .map((row) => [row.step, row.live, row.model]),
      ).toEqual([[1, '今日', '']])
      expect(
        timelineRows()
          .filter((row) => row.kind === 'event')
          .map((row) => [row.type, row.isTrusted, row.step]),
      ).toEqual([
        ['input', true, 1],
        ['compositionend', false, 2],
      ])
      expect(later).not.toHaveBeenCalled()
      expect(toJSON).not.toHaveBeenCalled()
      expect(fail).toHaveBeenCalledOnce()
      expect(
        timelineRows()
          .slice(-2)
          .map((row) => row.kind),
      ).toEqual(['failed', 'complete'])
      expect(driverRuns.at(-1)?.state).toEqual('page-exception')
      expect(driverRuns.at(-1)?.pageException).toEqual(error.message)
      expect(
        testArtifacts(context.task).filter((file) =>
          file.endsWith('timeline.jsonl'),
        ),
      ).toHaveLength(1)
    } finally {
      release.resolve()
    }
    const fault = (await result) as Error
    expect(fault.cause).toBe(error)
    expect(fault.message).toContain(error.message)
    expect(fail).toHaveBeenCalledOnce()
    expect(later).toHaveBeenCalledOnce()
  })

  test('Android keeps the timeline when only the boundary getter throws', async () => {
    let changed = false
    const error = new PageExceptionError('boundary failed')
    fake.opened = () =>
      loadGboardTextareaPage(
        '',
        'en-keyboard.xml',
        undefined,
        () => {
          if (changed) {
            throw error
          }
          return null
        },
        {
          change: () => {
            gboard.inputFromPage('tail')
            changed = true
          },
        },
        true,
      )
    await expect(
      runInChrome(
        'getter',
        {
          ...runOptions,
          steps: [{type: 'page', name: 'change'}, {type: 'enter'}],
        },
        connectGboard,
      ),
    ).rejects.toBe(error)
    const rows = timelineRows()
    expect(rows.map((row) => row.kind)).toEqual([
      'baseline',
      'start',
      'event',
      'failed',
      'complete',
    ])
    expect([rows[3].phase, rows[3].skipped]).toEqual(['boundary', 1])
  })

  test('Android keeps each attempt of a strict retry in its own timeline file', async (context) => {
    const implementation = vi.mocked(adb).getMockImplementation()!
    const pids = ['100 pidof exit 0\n', 'pidof exit 1\n', '200 pidof exit 0\n']
    vi.mocked(adb).mockImplementation((args, ...rest) =>
      args.join(' ').includes('pidof')
        ? Promise.resolve(pids.shift() ?? '200 pidof exit 0\n')
        : implementation(args, ...rest),
    )
    fake.opened = (opens) => {
      loadGboardTextareaPage(
        '',
        'ja-keyboard.xml',
        undefined,
        undefined,
        {
          input: () => {
            const field = fake.window!.document.querySelector('textarea')!
            field.value = '今日'
            field.dispatchEvent(new fake.window!.InputEvent('input'))
          },
          stall: () => {},
        },
        true,
      )
      if (opens === 1) {
        fake.evaluating = (expression) => {
          if (expression.includes('.action("stall"')) {
            throw new Error('Gboard window did not appear')
          }
        }
      } else {
        fake.evaluating = () => {}
      }
    }
    writePreparedLayout(runOptions.out, 'ja-JP')
    await timelineSession('ja-JP')
    const run = await jar(context).page('input').page('stall').run()
    expect(run.steps.map((step) => step.status)).toEqual(['done', 'done'])
    const call = driverRuns.findLast(
      (entry) => entry.test === context.task.name,
    )!
    const directory = callDirectory(call)!
    const stem = readdirSync(join(runOptions.out, directory))
      .filter((file) => file.endsWith('.timeline.jsonl'))
      .sort()
    expect(
      stem.map((file) => file.replace(/^.*?(-retry)?\.timeline\.jsonl$/, '$1')),
    ).toEqual(['-retry', ''])
    const [retry, first] = stem.map((file) =>
      readFileSync(join(runOptions.out, directory, file), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ) as [ReturnType<typeof timelineRows>, ReturnType<typeof timelineRows>]
    expect(first.map((row) => row.kind)).toEqual([
      'baseline',
      'start',
      'event',
      'boundary',
      'start',
      'failed',
      'complete',
    ])
    expect(retry.map((row) => row.kind)).toEqual([
      'baseline',
      'start',
      'event',
      'boundary',
      'start',
      'boundary',
      'complete',
    ])
    expect(first[0].attempt).not.toEqual(retry[0].attempt)
    expect(
      new Set(first.map((row) => row.attempt)).size +
        new Set(retry.map((row) => row.attempt)).size,
    ).toBe(2)
    expect(
      testArtifacts(context.task).filter((file) =>
        file.endsWith('.timeline.jsonl'),
      ),
    ).toEqual(stem.map((file) => join(directory, file)).sort())
  })

  test('Android keeps the saved prefix and the page error when the connection is lost before the tail', async (context) => {
    const error = new PageExceptionError('Editor state did not settle')
    fake.opened = () => {
      loadGboardTextareaPage(
        '',
        'ja-keyboard.xml',
        undefined,
        undefined,
        {
          input: () => {
            const field = fake.window!.document.querySelector('textarea')!
            field.value = '今日'
            field.dispatchEvent(new fake.window!.InputEvent('input'))
          },
          fail: () => {
            throw error
          },
        },
        true,
      )
      fake.evaluating = (expression) => {
        if (expression.includes('"kind":"failed"')) {
          throw new Error('socket closed')
        }
      }
    }
    writePreparedLayout(runOptions.out, 'ja-JP')
    await timelineSession('ja-JP')
    const fault = await jar(context)
      .page('input')
      .page('fail')
      .run()
      .catch((thrown: Error) => thrown)
    expect((fault as Error).cause).toBe(error)
    const rows = timelineRows()
    expect(rows.map((row) => row.kind)).toEqual([
      'baseline',
      'start',
      'event',
      'boundary',
      'start',
      'incomplete',
    ])
    expect(rows.at(-1)).toEqual({
      version: 1,
      attempt: rows[0].attempt,
      seq: rows.length,
      step: 2,
      kind: 'incomplete',
      reason: 'transport',
    })
  })

  test('Android warm-up records no timeline on a page that opts in', async () => {
    const implementation = vi.mocked(adb).getMockImplementation()!
    vi.mocked(adb).mockImplementation((args, ...rest) =>
      args.includes('input_method')
        ? Promise.resolve(inputMethodDump())
        : implementation(args, ...rest),
    )
    fake.opened = () => {
      loadGboardTextareaPage(
        '',
        'en-keyboard.xml',
        undefined,
        undefined,
        undefined,
        true,
      )
      const field = fake.window!.document.querySelector('textarea')!
      const keys = packageNodes(
        gboard.dump,
        'com.google.android.inputmethod.latin',
      )
      gboard.tap = (x, y) => {
        const key = keys.find(
          (node) => node.center[0] === x && node.center[1] === y,
        )
        if (key !== undefined && key.label.length === 1) {
          field.value += key.label.toLowerCase()
          field.dispatchEvent(
            new fake.window!.InputEvent('input', {inputType: 'insertText'}),
          )
        }
      }
    }
    writePreparedLayout(runOptions.out, 'en-US')
    await timelineSession('en-US')
    await prepareEnglishKeyboard(runOptions.out, runOptions.url).catch(() => {})
    expect(fake.opens).toBeGreaterThan(0)
    expect(
      readdirSync(runOptions.out, {recursive: true}).filter((file) =>
        String(file).includes('timeline'),
      ),
    ).toEqual([])
  })

  test('a page that re-mounts its field inside a page action keeps the events of both fields in the step and the run', async () => {
    fake.opened = () =>
      loadGboardTextareaPage('foo', 'en-keyboard.xml', undefined, undefined, {
        remount: async () => {
          gboard.inputFromPage('old')
          disconnects.get(fake.window!)!()
          await Promise.resolve()
          gboard.connect()
          gboard.inputFromPage('new')
        },
      })

    const run = await runInChrome(
      'remount-in-action',
      {
        ...runOptions,
        steps: [
          {type: 'enter'},
          {type: 'page', name: 'remount'},
          {type: 'backspace'},
        ],
      },
      connectGboard,
    )

    const data = (events: PageEvent[]) =>
      events.map((event) => event.data ?? event.inputType)
    expect({
      steps: run.steps.map((step) => data(step.events)),
      events: data(run.events),
    }).toEqual({
      steps: [
        ['insertLineBreak', 'insertLineBreak'],
        ['old', 'new'],
        ['deleteContentBackward', 'deleteContentBackward'],
      ],
      events: [
        'insertLineBreak',
        'insertLineBreak',
        'old',
        'new',
        'deleteContentBackward',
        'deleteContentBackward',
      ],
    })
  })

  test('a page step that starts while the page is between disconnect and connect waits for the page to connect again', async () => {
    const loads: unknown[] = []
    fake.opened = () =>
      loadGboardTextareaPage('foo', 'en-keyboard.xml', undefined, undefined, {
        load: (args) => {
          loads.push(args)
        },
      })
    fake.evaluating = (expression) => {
      if (expression.includes('.action("load"')) {
        fake.evaluating = () => {}
        remountGboardField()
      }
    }

    const run = await runInChrome(
      'remount-before-action',
      {...runOptions, steps: [{type: 'page', name: 'load', args: 'bar'}]},
      connectGboard,
    )

    expect({loads, status: run.steps.map((step) => step.status)}).toEqual({
      loads: ['bar'],
      status: ['done'],
    })
  })

  test("the compose step's readback of the composing text waits for a page between disconnect and connect", async () => {
    fake.opened = () => loadGboardTextareaPage('foo', 'en-keyboard.xml')
    let readbacks = 0
    fake.evaluating = (expression) => {
      // The read of the page's state alone, after the letters, not the boundary's.
      if (expression.includes('state()') && !expression.includes('selection')) {
        readbacks += 1
        if (readbacks === 1) {
          remountGboardField()
        }
      }
    }

    const run = await runInChrome(
      'compose-readback',
      {...runOptions, steps: [{type: 'compose', letters: 'k', commit: 'none'}]},
      connectGboard,
    )

    expect({readbacks, status: run.steps.map((step) => step.status)}).toEqual({
      readbacks: 2,
      status: ['done'],
    })
  })

  test('a page that disconnects in a step and never connects again fails within twenty checks, naming `connectJar`', async () => {
    fake.opened = () =>
      loadGboardTextareaPage('foo', 'en-keyboard.xml', undefined, undefined, {
        unmount: () => {
          disconnects.get(fake.window!)!()
        },
      })

    await expect(
      runInChrome(
        'unmounted',
        {
          ...runOptions,
          steps: [{type: 'page', name: 'unmount'}, {type: 'enter'}],
        },
        connectGboard,
      ),
    ).rejects.toThrow(
      "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
    )
    const after = fake.timeline.slice(
      fake.timeline.findIndex((entry) => entry.includes('.action("unmount"')) +
        1,
    )
    expect(after.filter((entry) => !entry.startsWith('phase'))).toEqual(
      Array.from({length: 20}, () => ['cdp FIELD_BOUNDARY', 'sleep 1']).flat(),
    )
  })

  test('the read of the page after a step that disconnected for good reads it once, without another connection wait', async () => {
    fake.opened = () =>
      loadGboardTextareaPage('foo', 'en-keyboard.xml', undefined, undefined, {
        unmount: () => {
          disconnects.get(fake.window!)!()
        },
      })
    const hooks: AttemptHooks = {inputSent: false}

    await expect(
      runInChrome(
        'unmounted-hooked',
        {
          ...runOptions,
          steps: [{type: 'page', name: 'unmount'}, {type: 'enter'}],
        },
        connectGboard,
        undefined,
        hooks,
      ),
    ).rejects.toThrow(
      "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
    )
    await hooks.readAfterFault!()
    const after = fake.timeline.slice(
      fake.timeline.findIndex((entry) => entry.includes('.action("unmount"')) +
        1,
    )
    expect(after.filter((entry) => !entry.startsWith('phase'))).toEqual([
      ...Array.from({length: 20}, () => [
        'cdp FIELD_BOUNDARY',
        'sleep 1',
      ]).flat(),
      'cdp FIELD_BOUNDARY',
    ])
  })

  test('an exception the page throws while the read after a fault reads the page fails that read at once', async () => {
    let throwing = false
    fake.opened = () =>
      loadGboardTextareaPage(
        'foo',
        'en-keyboard.xml',
        undefined,
        () => {
          if (throwing) {
            throw new Error('getState failed')
          }
          return null
        },
        {
          fail: () => {
            throwing = true
            throw new Error('action failed')
          },
        },
      )
    const hooks: AttemptHooks = {inputSent: false}

    await expect(
      runInChrome(
        'read-after-fault-throws',
        {...runOptions, steps: [{type: 'page', name: 'fail'}]},
        connectGboard,
        undefined,
        hooks,
      ),
    ).rejects.toThrow('action failed')
    const before = fake.timeline.length
    await expect(hooks.readAfterFault!()).rejects.toThrow('getState failed')
    expect(
      fake.timeline.slice(before).filter((entry) => !entry.startsWith('phase')),
    ).toEqual(['cdp FIELD_BOUNDARY'])
  })

  test('an exception the page throws while the driver reads the boundary still fails the step as a page exception at once', async () => {
    fake.opened = () =>
      loadGboardTextareaPage('foo', 'en-keyboard.xml', undefined, () => {
        if (fake.window!.document.querySelector('textarea')!.value !== 'foo') {
          throw new Error('getState failed')
        }
        return null
      })

    await expect(
      runInChrome(
        'state-throws',
        {...runOptions, steps: [{type: 'enter'}]},
        connectGboard,
      ),
    ).rejects.toThrow('getState failed')
    expect(
      fake.timeline.filter((entry) => entry === 'cdp FIELD_BOUNDARY'),
    ).toEqual(['cdp FIELD_BOUNDARY', 'cdp FIELD_BOUNDARY'])
  })

  test('a step that throws is recorded as failed, the steps after it as skipped, and the attempt throws', async () => {
    fake.opened = () =>
      loadGboardTextareaPage('foo', 'en-keyboard.xml', (xml) =>
        xml
          .replaceAll('content-desc="Enter"', 'content-desc="Ok"')
          .replaceAll('key_pos_ime_action', 'key_pos_ok'),
      )

    await expect(
      runInChrome(
        'no-enter',
        {
          ...runOptions,
          steps: [{type: 'backspace'}, {type: 'enter'}, {type: 'backspace'}],
        },
        connectGboard,
      ),
    ).rejects.toThrow('no Gboard enter key')

    expect(
      JSON.parse(readFileSync(join(runOptions.out, 'no-enter.json'), 'utf8'))
        .records,
    ).toEqual([
      {
        type: 'backspace',
        status: 'done',
        textAfter: 'fo',
        selectionAfter: {anchor: 2, focus: 2},
        focusedAfter: true,
        keys: ['Delete'],
        events: [
          {
            type: 'beforeinput',
            inputType: 'deleteContentBackward',
            data: null,
            text: 'foo',
            selection: {anchor: 3, focus: 3},
            isComposing: false,
            cancelable: false,
          },
          {
            type: 'input',
            inputType: 'deleteContentBackward',
            data: null,
            text: 'fo',
            selection: {anchor: 2, focus: 2},
            isComposing: false,
            cancelable: false,
          },
        ],
      },
      {
        type: 'enter',
        status: 'failed',
        reason: expect.stringMatching(/^Error: no Gboard enter key, labels: /),
        textAfter: null,
        selectionAfter: null,
        focusedAfter: null,
        keys: [],
        events: [],
      },
      {
        type: 'backspace',
        status: 'skipped',
        reason: 'step 2 failed',
        textAfter: null,
        selectionAfter: null,
        focusedAfter: null,
        keys: [],
        events: [],
      },
    ])
  })
})

const options: ResolvedRunOptions = {
  url: 'https://example.test/textarea.html',
  keyboard: 'en-US',
  steps: [],
  out: 'out',
}

/**
 * A page with a `textarea` that loads on the first sleep and calls `connectJar` on the `sleeps`th sleep
 * after, as a page that mounts its editor late does.
 */
function loadLateFieldPage(sleeps: number): void {
  const {window} = new JSDOM('<textarea></textarea>', {
    url: openedPageUrl(options.url),
    runScripts: 'outside-only',
  })
  fake.window = window as unknown as Window & typeof globalThis
  const field = window.document.querySelector('textarea')!
  field.getBoundingClientRect = () => new window.DOMRect(10, 20, 200, 80)
  let slept = 0
  const connect = () => {
    slept += 1
    if (slept < sleeps) {
      fake.pageModule = connect
      return
    }
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', window.document)
    disconnects.set(
      fake.window!,
      connectJar({getText: () => field.value, field}),
    )
  }
  fake.pageModule = () => {
    fake.pageModule = connect
  }
}

/** Navigate to a `loadLateFieldPage(sleeps)` document that has loaded and has not connected yet. */
function navigateToLateFieldPage(sleeps: number): void {
  loadLateFieldPage(sleeps)
  const pageModule = fake.pageModule!
  fake.pageModule = undefined
  pageModule()
}

/** Disconnect the page and connect it again on the next sleep, as a page that re-mounts its editor does. */
function reconnectField(): void {
  const field = fake.window!.document.querySelector('textarea')!
  disconnects.get(fake.window!)!()
  fake.pageModule = () => {
    disconnects.set(
      fake.window!,
      connectJar({getText: () => field.value, field}),
    )
  }
}

/** The `disconnect` of each fake page's connection, for pages a test reconnects. */
const disconnects = new Map<Window, () => void>()

function loadNamedTextareaPage(): void {
  const {window} = new JSDOM(
    '<div contenteditable="true">bar</div><textarea>foo</textarea>',
    {url: openedPageUrl(options.url), runScripts: 'outside-only'},
  )
  window.document.querySelector('div')!.getBoundingClientRect = () =>
    new window.DOMRect(0, 0, 10, 10)
  const field = window.document.querySelector('textarea')!
  field.getBoundingClientRect = () => new window.DOMRect(10, 20, 200, 80)
  fake.window = window as unknown as Window & typeof globalThis
  fake.pageModule = () => {
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', window.document)
    disconnects.set(
      fake.window!,
      connectJar({getText: () => field.value, field}),
    )
  }
}

const runOptions: Omit<ResolvedRunOptions, 'steps'> = {
  url: 'https://example.test/textarea.html',
  keyboard: 'en-US',
  out: 'out',
}

/**
 * A page with a `textarea` the page names, holding `text` when it loads, under a Gboard that shows
 * `keyboard`.
 * Tapping its Enter or Delete key edits the `textarea` at its caret the way Chrome does for Gboard's key.
 */
function loadGboardTextareaPage(
  text: string,
  keyboard: string,
  editDump: (xml: string) => string = (xml) => xml,
  getState?: () => Json,
  actions?: Parameters<typeof connectJar>[0]['actions'],
  timeline = false,
  model?: () => string,
): void {
  const {window} = new JSDOM('<textarea></textarea>', {
    url: openedPageUrl(runOptions.url),
    runScripts: 'outside-only',
  })
  gboard.shown = false
  const field = window.document.querySelector('textarea')!
  field.value = text
  field.getBoundingClientRect = () => new window.DOMRect(10, 20, 200, 80)
  fake.window = window as unknown as Window & typeof globalThis
  const dump = editDump(
    readFileSync(new URL(`../fixtures/${keyboard}`, import.meta.url), 'utf8'),
  )
  const keys = packageNodes(dump, 'com.google.android.inputmethod.latin')
  // Replaces the text before the caret with `edit`'s, firing `beforeinput` and `input` around it.
  const editField = (inputType: string, edit: (before: string) => string) => {
    field.dispatchEvent(new window.InputEvent('beforeinput', {inputType}))
    const before = edit(field.value.slice(0, field.selectionStart))
    field.value = before + field.value.slice(field.selectionEnd)
    field.setSelectionRange(before.length, before.length)
    field.dispatchEvent(new window.InputEvent('input', {inputType}))
  }
  gboard.dump = dump
  gboard.inputFromPage = (data) => {
    field.dispatchEvent(
      new window.InputEvent('input', {inputType: 'insertText', data}),
    )
  }
  gboard.tap = (x, y) => {
    const key = keys.find(
      (node) => node.center[0] === x && node.center[1] === y,
    )
    if (key?.id === 'key_pos_ime_action') {
      editField('insertLineBreak', (before) => `${before}\n`)
    }
    if (key?.id === 'key_pos_del') {
      editField('deleteContentBackward', (before) =>
        [...new Intl.Segmenter().segment(before)]
          .slice(0, -1)
          .map(({segment}) => segment)
          .join(''),
      )
    }
  }
  fake.pageModule = () => {
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', window.document)
    for (const global of [
      'InputEvent',
      'CompositionEvent',
      'HTMLTextAreaElement',
      'HTMLInputElement',
    ] as const) {
      vi.stubGlobal(global, window[global])
    }
    gboard.connect()
    if (timeline) {
      const bridge = (window as {__thumbjar?: Bridge}).__thumbjar!
      const state = bridge.state
      bridge.state = () => JSON.parse(JSON.stringify(state()))
    }
  }
  gboard.connect = () => {
    disconnects.set(
      fake.window!,
      connectJar({
        ...(timeline && {timeline}),
        getText: model ?? (() => field.value),
        field,
        ...(getState && {getState}),
        ...(actions && {actions}),
      }),
    )
  }
}

/** Disconnect the `loadGboardTextareaPage` page now and connect it again on the driver's next sleep, as a page that re-mounts its editor does. */
function remountGboardField(): void {
  disconnects.get(fake.window!)!()
  fake.pageModule = () => gboard.connect()
}

/** A page and Gboard where each letter key adds its letter to the field, except the second `o` of a word. */
function useGboardTextarea(getState?: () => Json): void {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-run-'))
  options.out = out
  runOptions.out = out
  writePreparedLayout(out, 'en-US')
  const adbImplementation = vi.mocked(adb).getMockImplementation()!
  vi.mocked(adb).mockImplementation((args) =>
    args.includes('input_method')
      ? Promise.resolve(inputMethodDump())
      : adbImplementation(args),
  )
  onTestFinished(() => {
    vi.mocked(adb).mockImplementation(adbImplementation)
    vi.unstubAllEnvs()
  })
  fake.foreground = 'com.android.chrome'
  fake.opened = () => {
    loadGboardTextareaPage('', 'en-keyboard.xml', undefined, getState)
    const field = fake.window!.document.querySelector('textarea')!
    const keys = packageNodes(
      gboard.dump,
      'com.google.android.inputmethod.latin',
    )
    let letters = ''
    gboard.tap = (x, y) => {
      const key = keys.find(
        (node) => node.center[0] === x && node.center[1] === y,
      )
      if (key === undefined || key.label.length !== 1) {
        return
      }
      letters += key.label.toLowerCase()
      if (letters === 'foo') {
        return
      }
      field.dispatchEvent(
        new fake.window!.InputEvent('beforeinput', {inputType: 'insertText'}),
      )
      field.value += key.label.toLowerCase()
      field.dispatchEvent(
        new fake.window!.InputEvent('input', {inputType: 'insertText'}),
      )
    }
  }
}

const gboard = {
  shown: true,
  dump: '',
  tap: (_x: number, _y: number) => {},
  /** Fire an `input` event of `data` on the field that changes nothing, as the page itself could. */
  inputFromPage: (_data: string) => {},
  /** Connect the `loadGboardTextareaPage` page to the jar. */
  connect: () => {},
}

function writePreparedLayout(out: string, keyboard: string) {
  writeFileSync(
    join(out, 'gboard-layout.json'),
    JSON.stringify({keyboard, hash: '1'}),
  )
}

function inputMethodDump(): string {
  const japanese = isJapanese(
    packageKeys(gboard.dump, 'com.google.android.inputmethod.latin').keys(),
  )
  const tag = japanese ? 'ja-JP' : 'en-US'
  return `mInputShown=true
mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@1
mSubtypeLanguageTag=${tag} mSubtypeHashCode=1`
}

function connectGboard() {
  return Promise.resolve({
    info: () => Promise.resolve({productName: 'fake'}),
    windowSize: () => Promise.resolve([1080, 2400]),
    appCurrent: () =>
      Promise.resolve({package: fake.foreground, activity: 'Main', pid: 1}),
    screenshot: () => Promise.resolve(),
    find: () => ({exists: () => Promise.resolve(false)}),
    dumpHierarchy: () =>
      Promise.resolve(gboard.shown ? gboard.dump : webView()),
    click: (x: number, y: number) => {
      gboard.shown = true
      fake.timeline.push(`tap ${x},${y}`)
      gboard.tap(x, y)
      return Promise.resolve()
    },
  } as never)
}

function webView(top = 0, left = 0) {
  return `<node class="android.webkit.WebView" package="com.android.chrome" bounds="[${left},${top}][1080,2338]"/>`
}

function connectDevice(xml = webView()) {
  return Promise.resolve({
    dumpHierarchy: () => Promise.resolve(xml),
    info: () => Promise.resolve({productName: 'fake'}),
    windowSize: () => Promise.resolve([1080, 2400]),
    appCurrent: () =>
      Promise.resolve({package: fake.foreground, activity: 'Main', pid: 1}),
    screenshot: () => Promise.resolve(),
    find: () => ({exists: () => Promise.resolve(false)}),
    click: (x: number, y: number) => {
      fake.timeline.push(`tap ${x},${y}`)
      return Promise.reject(new Error('stop after the tap'))
    },
  } as never)
}

function connectTappingDevice() {
  return Promise.resolve({
    dumpHierarchy: () => Promise.resolve(webView()),
    info: () => Promise.resolve({productName: 'fake'}),
    windowSize: () => Promise.resolve([1080, 2400]),
    appCurrent: () =>
      Promise.resolve({package: fake.foreground, activity: 'Main', pid: 1}),
    screenshot: () => Promise.resolve(),
    find: () => ({exists: () => Promise.resolve(false)}),
    click: (x: number, y: number) => {
      fake.timeline.push(`tap ${x},${y}`)
      return Promise.resolve()
    },
  } as never)
}

/**
 * The arguments `am` receives on the device. `adb shell` joins its arguments with spaces into one command
 * for the device's POSIX shell, so this runs that command with `am` replaced by a recorder.
 */
function deviceShellArguments(args: string[]): string[] {
  expect(args[0]).toEqual('shell')
  const {error, signal, status, stdout} = spawnSync(
    '/bin/sh',
    ['-c', `am() { printf '%s\\0' am "$@"; }; ${args.slice(1).join(' ')}`],
    {encoding: 'utf8'},
  )
  expect({error, signal, status}).toEqual({
    error: undefined,
    signal: null,
    status: 0,
  })
  return stdout.split('\0').slice(0, -1)
}

/** `xml` with the Gboard keys of each resource id in `labels` labelled as it says, as another language labels them. */
function relabel(xml: string, labels: Record<string, string>): string {
  return xml.replace(
    /(resource-id="com\.google\.android\.inputmethod\.latin:id\/(key_pos_\w+)"[^>]*content-desc=")[^"]*"/g,
    (tag, start: string, id: string) =>
      labels[id] === undefined ? tag : `${start}${labels[id]}"`,
  )
}

function fixtureNodes(fixture: string) {
  return packageNodes(
    readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    'com.google.android.inputmethod.latin',
  )
}

function fixtureKeys(fixture: string): Map<string, [number, number]> {
  return packageKeys(
    readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    'com.google.android.inputmethod.latin',
  )
}

async function chromeButtonDevice(
  errors: Error[],
  disappearOnError = false,
): Promise<Device> {
  const device: Device = await connectDevice()
  let visible = true
  device.find = (selector) => {
    if (
      selector.packageName !== 'com.android.chrome' ||
      selector.text !== 'No thanks'
    ) {
      return new UiObject(
        {rpc: () => Promise.resolve(false)} as never,
        selector,
      )
    }
    return new UiObject(
      {
        waitTimeout: 20,
        rpc: (method: string) => {
          fake.timeline.push(`chrome ${method}`)
          if (method === 'objInfo') {
            const error = errors.shift()
            if (error !== undefined) {
              if (disappearOnError) {
                visible = false
              }
              return Promise.reject(error)
            }
            return Promise.resolve({
              bounds: {left: 0, top: 0, right: 20, bottom: 20},
            })
          }
          return Promise.resolve(visible)
        },
        click: () => {
          fake.timeline.push('chrome tap')
          visible = false
          return Promise.resolve()
        },
      } as never,
      selector,
    )
  }
  return device
}
