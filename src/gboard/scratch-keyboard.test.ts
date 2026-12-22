import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {adb} from '../device/adb.ts'
import {openedPageUrl} from '../device/page-url.ts'
import {Device} from '../device/u2.ts'
import {connectJar} from '../page.ts'
import {withKeyboardPage} from '../prepare/keyboard-page.ts'
import {FIELD_FOCUSED} from './field.ts'
import {
  openScratchKeyboard,
  raiseJapaneseKeyboard,
  scratchKeyboard,
  selectGboard,
} from './scratch-keyboard.ts'

const fake = vi.hoisted(() => ({
  window: undefined as (Window & typeof globalThis) | undefined,
  timeline: [] as string[],
  intents: [] as string[],
  currentUrls: [] as string[],
  foreground: '',
  opened: (_opens: number) => {},
  opens: 0,
  inputShown: true,
  subtype: (): string => 'en-US',
  defaultIme: '',
  imeCalls: [] as string[],
}))

vi.mock(import('../device/adb.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  adb: vi.fn((args: string[]) => {
    if (args[1]?.startsWith('am start')) {
      fake.opens += 1
      fake.intents.push(args[1]!)
      fake.timeline.push('open')
      fake.opened(fake.opens)
    }
    if (args.includes('input_method')) {
      return Promise.resolve(
        fake.inputShown
          ? `mInputShown=true
mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@1
mSubtypeLanguageTag=${fake.subtype()} mSubtypeHashCode=1`
          : '',
      )
    }
    if (args[1] === 'ime') {
      fake.imeCalls.push(args.slice(1).join(' '))
      if (args[2] === 'set') {
        fake.defaultIme = args[3]!
      }
    }
    if (args.includes('default_input_method')) {
      return Promise.resolve(`${fake.defaultIme}\n`)
    }
    if (args[1] === 'log') {
      fake.timeline.push(`mark ${args.at(-1)}`)
    }
    return Promise.resolve('')
  }),
}))

vi.mock(import('../device/cdp.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  setCurrentUrl: (url: string) => {
    fake.currentUrls.push(url)
  },
  cdpEval: (expression: string) =>
    Promise.resolve(fake.window!.eval(expression)),
}))

vi.mock(import('../device/util.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  sleep: () => Promise.resolve(),
  phase: () => {},
}))

const GBOARD_KEYS = {
  english: fixture('en-keyboard.xml'),
  englishWithLanguageKey: fixture('ja-next-language.xml'),
  japanese: fixture('ja-keyboard.xml'),
}

// The out directory each test writes its artifacts to.
let out = ''

beforeEach(() => {
  vi.mocked(adb).mockClear()
  fake.timeline = []
  fake.intents = []
  fake.currentUrls = []
  fake.opens = 0
  fake.opened = () => {}
  fake.inputShown = true
  fake.defaultIme = ''
  fake.imeCalls = []
  out = mkdtempSync(join(tmpdir(), 'thumbjar-scratch-'))
  writeFileSync(
    join(out, 'gboard-layout.json'),
    JSON.stringify({keyboard: 'ja-JP', hash: '1'}),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe(openScratchKeyboard.name, () => {
  test('taps Wait on an ANR dialog before it looks for the field', async () => {
    fake.foreground = 'com.android.chrome'
    fake.opened = () => loadScratchPage()
    const device = fakeDevice({dumps: [GBOARD_KEYS.english], anr: true})

    await openScratchKeyboard(
      'https://example.test/textarea.html',
      () => Promise.resolve(device.device),
      out,
    )

    expect(
      fake.timeline.filter(
        (entry) => entry === 'open' || entry.startsWith('tap'),
      ),
    ).toEqual(['open', 'tap Wait', 'tap 110,335'])
  })

  test('opens the page again when Chrome is not in front once it loaded, before it taps the field', async () => {
    fake.foreground = 'com.google.android.apps.nexuslauncher'
    fake.opened = (opens) => {
      loadScratchPage()
      if (opens === 2) {
        fake.foreground = 'com.android.chrome'
      }
    }
    const device = fakeDevice({dumps: [GBOARD_KEYS.english]})

    await openScratchKeyboard(
      'https://example.test/textarea.html',
      () => Promise.resolve(device.device),
      out,
    )

    expect(
      fake.timeline.filter(
        (entry) => entry === 'open' || entry.startsWith('tap'),
      ),
    ).toEqual(['open', 'open', 'tap 110,335'])
  })

  test.each(['', '?mode=a'])(
    'opens a URL no device test opens, for a test page with query %j',
    async (query) => {
      const pageUrl = `https://example.test/editor.html${query}`
      fake.foreground = 'com.android.chrome'
      fake.opened = () => loadScratchPage()
      const device = fakeDevice({dumps: [GBOARD_KEYS.english]})

      await openScratchKeyboard(
        pageUrl,
        () => Promise.resolve(device.device),
        out,
      )

      const openedUrls = fake.intents.map(
        (intent) => /-d '?(\S+?)'? com\.android\.chrome/.exec(intent)?.[1],
      )
      expect(openedUrls).toHaveLength(1)
      expect(openedUrls[0]).toMatch(/^https:\/\/example\.test\/editor\.html\?/)
      expect(openedUrls[0]).not.toEqual(openedPageUrl(pageUrl))
      expect(fake.currentUrls).toEqual([openedUrls[0]])
    },
  )

  test.each(['englishWithLanguageKey', 'japanese'] as const)(
    'leaves Gboard on the layout it opened on, %s',
    async (layout) => {
      fake.foreground = 'com.android.chrome'
      fake.opened = () => loadScratchPage()
      const device = fakeDevice({dumps: [GBOARD_KEYS[layout]]})

      await openScratchKeyboard(
        'https://example.test/textarea.html',
        () => Promise.resolve(device.device),
        out,
      )

      expect(fake.timeline.filter((entry) => entry.startsWith('tap'))).toEqual([
        'tap 110,335',
      ])
    },
  )
})

describe(raiseJapaneseKeyboard.name, () => {
  test.each(['reverse', 'forward'])(
    'cleans up only an installed reverse when adb %s fails before connecting',
    async (command) => {
      if (command === 'forward') {
        vi.mocked(adb).mockResolvedValueOnce('')
      }
      vi.mocked(adb).mockRejectedValueOnce(new Error(`${command} failed`))
      let url = ''
      await expect(
        withKeyboardPage(async (page, connect) => {
          url = page.url
          await raiseJapaneseKeyboard(page, connect, out)
        }, 'ignore'),
      ).rejects.toThrow(`${command} failed`)
      const port = `tcp:${new URL(url).port}`
      expect(reverseCalls()).toEqual(
        command === 'forward'
          ? [
              ['reverse', port, port],
              ['reverse', '--remove', port],
            ]
          : [['reverse', port, port]],
      )
      await expect(fetch(url)).rejects.toThrow()
    },
  )

  test.each([true, false])(
    'opens an unfocused connected textarea and releases both connections and its reverse (switch succeeds: %s)',
    async (switches) => {
      fake.foreground = 'com.android.chrome'
      const first = fakeDevice({dumps: [GBOARD_KEYS.english]})
      first.info.mockRejectedValueOnce(new Error('uiautomator2 not ready'))
      const next = fakeDevice({
        dumps: [GBOARD_KEYS.englishWithLanguageKey],
        onTap: (label) =>
          switches && label === 'Next language'
            ? [GBOARD_KEYS.japanese]
            : undefined,
      })
      if (!switches) {
        fake.subtype = () => 'ja-JP'
      }
      vi.spyOn(Device, 'connect')
        .mockResolvedValueOnce(first.device)
        .mockResolvedValueOnce(next.device)
      let url = ''
      const run = withKeyboardPage(async (page, connect) => {
        url = page.url
        const field = await mountKeyboardPage(url)
        expect(field.hasAttribute('autofocus')).toBe(false)
        expect(fake.window!.eval('window.__thumbjar.field()')).toBe(field)
        expect(fake.window!.eval(FIELD_FOCUSED)).toBe(false)
        await raiseJapaneseKeyboard(page, connect, out)
        expect((await fetch(url)).ok).toBe(true)
      }, 'ignore')
      if (switches) {
        await run
      } else {
        await expect(run).rejects.toThrow('Gboard did not switch to Japanese')
      }
      expect(fake.currentUrls).toEqual([`${url}?thumbjar=dictionary-reload`])
      expect(fake.timeline).toContain('tap 110,335')
      expect(fake.timeline).toContain('tap Next language')
      expect(first.close).toHaveBeenCalledOnce()
      expect(next.close).toHaveBeenCalledOnce()
      const port = `tcp:${new URL(url).port}`
      expect(reverseCalls()).toEqual([
        ['reverse', port, port],
        ['reverse', '--remove', port],
      ])
      expect(vi.mocked(adb).mock.calls.map(([args]) => args)).toContainEqual([
        'shell',
        'am',
        'force-stop',
        'com.android.chrome',
      ])
      await expect(fetch(url)).rejects.toThrow()
    },
  )
})

describe(withKeyboardPage.name, () => {
  const closeFailure = new Error('stopServer: ping failed')

  function connectTwo(closeFailures: 'throw' | 'ignore', primary?: Error) {
    const first = fakeDevice({dumps: [GBOARD_KEYS.english]})
    const second = fakeDevice({dumps: [GBOARD_KEYS.english]})
    first.close.mockRejectedValueOnce(closeFailure)
    vi.spyOn(Device, 'connect')
      .mockResolvedValueOnce(first.device)
      .mockResolvedValueOnce(second.device)
    let url = ''
    const run = withKeyboardPage(async (page, connect) => {
      url = page.url
      page.onReverse?.('4321')
      await connect()
      await connect()
      if (primary) {
        throw primary
      }
    }, closeFailures)
    return {run, first, second, url: () => url}
  }

  test('fails discovery when a device close rejects, after closing every device and tearing down', async () => {
    const {run, first, second, url} = connectTwo('throw')

    await expect(run).rejects.toThrow(closeFailure)
    expect(first.close).toHaveBeenCalledOnce()
    expect(second.close).toHaveBeenCalledOnce()
    expect(reverseCalls()).toEqual([['reverse', '--remove', 'tcp:4321']])
    await expect(fetch(url())).rejects.toThrow()
  })

  test('keeps the primary failure when a device close also rejects', async () => {
    const primary = new Error('walk failed')
    const {run, second} = connectTwo('throw', primary)

    await expect(run).rejects.toThrow(primary)
    expect(second.close).toHaveBeenCalledOnce()
  })

  test('ignores a rejecting device close for the dictionary reload, still closing every device', async () => {
    const {run, first, second, url} = connectTwo('ignore')

    await run
    expect(first.close).toHaveBeenCalledOnce()
    expect(second.close).toHaveBeenCalledOnce()
    expect(reverseCalls()).toEqual([['reverse', '--remove', 'tcp:4321']])
    await expect(fetch(url())).rejects.toThrow()
  })
})

function reverseCalls() {
  return vi
    .mocked(adb)
    .mock.calls.map(([args]) => args)
    .filter(([command]) => command === 'reverse')
}

describe(scratchKeyboard.name, () => {
  test('swipes Space to reach Japanese when the English layout shows no language key', async () => {
    const device = fakeDevice({
      dumps: [GBOARD_KEYS.english],
      onSwipe: () => [GBOARD_KEYS.japanese],
    })

    await scratchKeyboard(device.device, out).switchToJapanese()

    expect(
      fake.timeline.filter(
        (entry) => entry.startsWith('tap') || entry.startsWith('swipe'),
      ),
    ).toEqual(['swipe 443,2196 -> 743,2196'])
  })

  test('taps the language key to reach Japanese when the layout shows one', async () => {
    const device = fakeDevice({
      dumps: [GBOARD_KEYS.englishWithLanguageKey],
      onTap: (label) =>
        label === 'Next language' ? [GBOARD_KEYS.japanese] : undefined,
    })

    await scratchKeyboard(device.device, out).switchToJapanese()

    expect(
      fake.timeline.filter(
        (entry) => entry.startsWith('tap') || entry.startsWith('swipe'),
      ),
    ).toEqual(['tap Next language'])
  })

  test('taps the language key by its id when Gboard labels it in a third language', async () => {
    const russian = GBOARD_KEYS.englishWithLanguageKey.replace(
      'content-desc="Next language"',
      'content-desc="Следующий язык"',
    )
    const device = fakeDevice({
      dumps: [russian],
      onTap: (label) =>
        label === 'Следующий язык' ? [GBOARD_KEYS.japanese] : undefined,
    })

    await scratchKeyboard(device.device, out).switchToJapanese()

    expect(
      fake.timeline.filter(
        (entry) => entry.startsWith('tap') || entry.startsWith('swipe'),
      ),
    ).toEqual(['tap Следующий язык'])
  })

  test('fails when Gboard still shows the English layout after the language key tap', async () => {
    const device = fakeDevice({
      dumps: [GBOARD_KEYS.englishWithLanguageKey],
      onTap: () => undefined,
    })
    // Android still reports the prepared subtype, as it does when the tap misses.
    fake.subtype = () => 'ja-JP'

    await expect(
      scratchKeyboard(device.device, out).switchToJapanese(),
    ).rejects.toThrow('Gboard did not switch to Japanese')
  })

  test('refuses a Japanese layout that is not romaji QWERTY', async () => {
    const device = fakeDevice({
      dumps: [GBOARD_KEYS.englishWithLanguageKey],
      onTap: (label) =>
        label === 'Next language'
          ? [withoutKey(GBOARD_KEYS.japanese, 'k')]
          : undefined,
    })

    await expect(
      scratchKeyboard(device.device, out).switchToJapanese(),
    ).rejects.toThrow('japanese layout is not romaji QWERTY')
  })

  test('logs its marker to the capture before it switches', async () => {
    const device = fakeDevice({
      dumps: [GBOARD_KEYS.englishWithLanguageKey],
      onTap: (label) =>
        label === 'Next language' ? [GBOARD_KEYS.japanese] : undefined,
    })
    const keyboard = scratchKeyboard(device.device, out)

    const marker = await keyboard.markCapture()
    await keyboard.switchToJapanese()

    expect(
      fake.timeline.filter(
        (entry) => entry.startsWith('tap') || entry.startsWith('mark'),
      ),
    ).toEqual([`mark ${marker}`, 'tap Next language'])
  })
})

describe(selectGboard.name, () => {
  const GBOARD_IME =
    'com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME'

  test('enables and selects Gboard when the force-stop left another keyboard selected, and checks it took', async () => {
    fake.defaultIme =
      'com.google.android.tts/com.google.android.apps.speech.tts.googletts.settings.asr.voiceime.VoiceInputMethodService'

    await selectGboard()

    expect({calls: fake.imeCalls, selected: fake.defaultIme}).toEqual({
      calls: [`ime enable ${GBOARD_IME}`, `ime set ${GBOARD_IME}`],
      selected: GBOARD_IME,
    })
  })

  test('fails when Android still names another keyboard after the selection', async () => {
    const adbImplementation = vi.mocked(adb).getMockImplementation()!
    vi.mocked(adb).mockImplementation((args, timeout) =>
      args.includes('default_input_method')
        ? Promise.resolve('com.example.other/.Ime\n')
        : adbImplementation(args, timeout),
    )
    try {
      await expect(selectGboard()).rejects.toThrow(
        `Gboard is not the selected keyboard after \`ime set ${GBOARD_IME}\`: Android selects 'com.example.other/.Ime'`,
      )
    } finally {
      vi.mocked(adb).mockImplementation(adbImplementation)
    }
  })
})

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')
}

/** `xml` with the Gboard key labelled `label` relabelled, as a Japanese layout other than romaji QWERTY lacks it. */
function withoutKey(xml: string, label: string): string {
  return xml.replaceAll(`content-desc="${label}"`, 'content-desc="か"')
}

/** A page with a textarea at (110, 60) that connects to the jar, as the scratch page does. */
function loadScratchPage(): void {
  const field = mountPage(
    '<textarea></textarea>',
    'https://example.test/textarea.html',
  )
  connectJar({getText: () => field.value, field})
}

async function mountKeyboardPage(url: string) {
  const moduleUrl = (source: string) =>
    `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
  const field = mountPage(await (await fetch(url)).text(), url)
  const script = field.ownerDocument.querySelector(
    'script[type=module]',
  )!.textContent
  const module = await (await fetch(new URL('./page.js', url))).text()
  const source = script.replace('./page.js', moduleUrl(module))
  await import(`${moduleUrl(source)}#${new URL(url).pathname}`)
  return field
}

function mountPage(html: string, url: string) {
  const {window} = new JSDOM(html, {
    url,
    runScripts: 'outside-only',
  })
  const field = window.document.querySelector('textarea')!
  field.getBoundingClientRect = () => new window.DOMRect(10, 20, 200, 80)
  fake.window = window as unknown as Window & typeof globalThis
  for (const global of [
    'document',
    'HTMLElement',
    'HTMLTextAreaElement',
    'HTMLInputElement',
    'InputEvent',
    'CompositionEvent',
  ] as const) {
    vi.stubGlobal(global, window[global])
  }
  vi.stubGlobal('window', window)
  return field
}

/**
 * A uiautomator2 device whose Gboard dumps come from `dumps`, last one repeating. A tap on a Gboard key
 * calls `onTap` with its label and a swipe calls `onSwipe`, and either may return the dumps that follow.
 * With `anr`, an "isn't responding" dialog shows until its Wait button is tapped.
 */
function fakeDevice({
  dumps,
  onTap = () => undefined,
  onSwipe = () => undefined,
  anr = false,
}: {
  dumps: string[]
  onTap?: (label: string) => string[] | undefined
  onSwipe?: () => string[] | undefined
  anr?: boolean
}) {
  let queue = [...dumps]
  let dialog = anr
  const current = () => queue[0]!
  fake.subtype = () =>
    /content-desc="[^"]*(空白|かな|変換|確定|ABC|記号)/.test(current())
      ? 'ja-JP'
      : 'en-US'
  const advance = () => {
    if (queue.length > 1) {
      queue = queue.slice(1)
    }
  }
  const labelAt = (x: number, y: number) =>
    [
      ...current().matchAll(
        /content-desc="([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g,
      ),
    ].find(
      (match) =>
        Math.floor((Number(match[2]) + Number(match[4])) / 2) === x &&
        Math.floor((Number(match[3]) + Number(match[5])) / 2) === y,
    )?.[1]
  const device = {
    waitTimeout: 10,
    info: vi.fn(() => Promise.resolve({productName: 'fake'})),
    close: vi.fn(() => Promise.resolve()),
    windowSize: () => Promise.resolve([1080, 2400]),
    appCurrent: () =>
      Promise.resolve({package: fake.foreground, activity: 'Main', pid: 1}),
    screenshot: () => Promise.resolve(),
    find: (selector: {textContains?: string; text?: string}) => ({
      exists: () =>
        Promise.resolve(
          dialog &&
            (selector.textContains === "isn't responding" ||
              selector.text === 'Wait'),
        ),
      getText: () => Promise.resolve("Pixel Launcher isn't responding"),
      click: () => {
        if (dialog && selector.text === 'Wait') {
          fake.timeline.push('tap Wait')
          dialog = false
        }
        return Promise.resolve()
      },
    }),
    dumpHierarchy: () => {
      const dump = current()
      advance()
      return Promise.resolve(dump)
    },
    click: (x: number, y: number) => {
      const label = labelAt(x, y)
      fake.timeline.push(label === undefined ? `tap ${x},${y}` : `tap ${label}`)
      const next = label === undefined ? undefined : onTap(label)
      if (next !== undefined) {
        queue = next
      }
      return Promise.resolve()
    },
    swipe: (fromX: number, fromY: number, toX: number, toY: number) => {
      fake.timeline.push(`swipe ${fromX},${fromY} -> ${toX},${toY}`)
      const next = onSwipe()
      if (next !== undefined) {
        queue = next
      }
      return Promise.resolve()
    },
  }
  return {device: device as never, info: device.info, close: device.close}
}
