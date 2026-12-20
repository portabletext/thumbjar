import {spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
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
import {adb} from '../device/adb.ts'
import {openedPageUrl} from '../device/page-url.ts'
import {RPCError, UiObject, type Device} from '../device/u2.ts'
import {graphemeOffset} from '../graphemes.ts'
import {connectJar} from '../page.ts'
import type {Json, PageEvent, ResolvedRunOptions} from '../steps.ts'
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
      "phase field rect {'x': 110, 'y': 60, 'devicePixelRatio': 1, 'innerHeight': 768, 'screenHeight': 768}, tapping 110,60 on 1080x2400",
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
  Object.defineProperty(window.screen, 'height', {value: 768})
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
  Object.defineProperty(window.screen, 'height', {value: 768})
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
): void {
  const {window} = new JSDOM('<textarea></textarea>', {
    url: openedPageUrl(runOptions.url),
    runScripts: 'outside-only',
  })
  Object.defineProperty(window.screen, 'height', {value: 768})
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
  }
  gboard.connect = () => {
    disconnects.set(
      fake.window!,
      connectJar({
        getText: () => field.value,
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
    dumpHierarchy: () => Promise.resolve(gboard.dump),
    click: (x: number, y: number) => {
      fake.timeline.push(`tap ${x},${y}`)
      gboard.tap(x, y)
      return Promise.resolve()
    },
  } as never)
}

function connectDevice() {
  return Promise.resolve({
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
