import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, test} from 'vitest'
import {
  invalidateKeyMap,
  KeyUnavailableError,
  pageIdentity,
  routeToCharacter,
  StaleKeyMapError,
  walkKeyboard,
  writeKeyMap,
  type ClassifiedKey,
  type KeyMap,
} from '../key-map.ts'
import {
  iosKeyboardGrid,
  iosKeyboardWalk,
  iosLayout,
  iosWalkableKeys,
  selectIosLayout,
  typeIosText,
  walkIosKeyboard,
  type IosKeyboardSession,
  type IosTypingSession,
} from './key-map.ts'
import {
  composing,
  dumped,
  ipadPages,
  simulator,
  unknown,
  xml,
  type Page,
} from './simulator.test-support.ts'

const walkable = (page: Page) =>
  iosWalkableKeys(iosKeyboardGrid(xml[page])).map(({id}) => id)

describe(iosKeyboardGrid.name, () => {
  test('reads the keys inside the keyboard layout in document order', () => {
    const keys = iosKeyboardGrid(xml['romaji-letters'])
    expect(keys.map(({slot}) => slot)).toEqual(keys.map((_, index) => index))
    expect(keys[0]).toEqual({id: 'q', label: 'q', slot: 0, center: [20, 613]})
    expect(keys.find(({id}) => id === 'more')).toEqual({
      id: 'more',
      label: '数字',
      slot: 29,
      center: [25, 775],
    })
    // The 前へ/次へ/完了 bar, the globe and dictation are outside the layout.
    expect(keys.map(({id}) => id)).not.toContain('前へ')
    expect(keys.map(({id}) => id)).not.toContain('次のキーボード')
    expect(keys.map(({id}) => id)).not.toContain('dictation')
    expect(keys.map(({id}) => id)).toContain('delete')
    expect(keys.map(({id}) => id)).toContain('Return')
  })

  test('unescapes entities and drops padding keys', () => {
    const padded = xml['english-numbers'].replace(
      '<XCUIElementTypeKey type="XCUIElementTypeKey" name="1"',
      '<XCUIElementTypeKey type="XCUIElementTypeKey" name="Padding-Left" label="Padding-Left" x="0" y="583" width="0" height="0"/><XCUIElementTypeKey type="XCUIElementTypeKey" name="1"',
    )
    const keys = iosKeyboardGrid(padded)
    expect(keys.map(({id}) => id)).not.toContain('Padding-Left')
    expect(keys[0]).toEqual({id: '1', label: '1', slot: 0, center: [20, 613]})
    expect(keys.map(({label}) => label)).toContain('"')
  })

  test('has no keys without a keyboard layout', () => {
    expect(
      iosKeyboardGrid(
        '<AppiumAUT><XCUIElementTypeButton name="完了" label="完了" x="0" y="0" width="1" height="1"/></AppiumAUT>',
      ),
    ).toEqual([])
  })
})

describe(iosWalkableKeys.name, () => {
  test.each<[Page, string]>([
    [
      'romaji-letters',
      'q w e r t y u i o p a s d f g h j k l ー shift z x c v b n m more',
    ],
    [
      'romaji-uppercase',
      'Q W E R T Y U I O P A S D F G H J K L ー shift Z X C V B N M more',
    ],
    [
      'romaji-numbers',
      '1 2 3 4 5 6 7 8 9 0 - / : @ ( ) 「 」 ¥ アンパサンド shift 。 、 ？ ！ 顔文字 more',
    ],
    [
      'romaji-symbols',
      '[ ] { } # % ^ * + = _ \\ ; | < > " \' $ € shift . , ？ ！ ・ more',
    ],
    [
      'english-letters',
      'q w e r t y u i o p a s d f g h j k l shift z x c v b n m more',
    ],
    [
      'english-uppercase',
      'Q W E R T Y U I O P A S D F G H J K L shift Z X C V B N M more',
    ],
    [
      'english-numbers',
      '1 2 3 4 5 6 7 8 9 0 - / : ; ( ) ¥ ampersand @ " shift . , ? ! \' more',
    ],
    [
      'english-symbols',
      "[ ] { } # % ^ * + = _ \\ | ~ < > $ € £ • shift . , ? ! ' more",
    ],
    [
      'kana-letters',
      '完了 あ か さ 逆順 た な は 　 文字 ま や ら 顔文字 わ 、',
    ],
  ])(
    '%s leaves out delete, return, emoji, the globe, dictation and the space key',
    (page, ids) => {
      expect(walkable(page)).toEqual(ids.split(' '))
    },
  )
})

function expectSingleSpace(keys: ReturnType<typeof iosKeyboardGrid>) {
  const spaces = keys.filter(({id}) =>
    ['space', ' ', '空白', '半角空白', '全角空白'].includes(id),
  )
  expect(spaces).toHaveLength(1)
  expect(iosWalkableKeys(keys)).not.toContain(spaces[0])
}

describe('iPad English on iOS 26.2', () => {
  const source = (page: string) =>
    readFileSync(
      new URL(`../fixtures/ios-ipad-${page}.xml`, import.meta.url),
      'utf8',
    )
  const letters = iosKeyboardGrid(source('pro-english-letters'))
  const uppercase = iosKeyboardGrid(source('pro-english-uppercase'))
  const numbers = iosKeyboardGrid(source('pro-english-numbers'))
  const returned = iosKeyboardGrid(source('pro-english-numbers-returned'))
  const symbols = iosKeyboardGrid(source('pro-english-symbols'))
  const mini = iosKeyboardGrid(source('mini-english-letters'))
  const miniNumbers = iosKeyboardGrid(source('mini-english-numbers'))
  const pages = Object.entries({
    letters,
    uppercase,
    numbers,
    returned,
    symbols,
    mini,
    miniNumbers,
  })

  test('returning from symbols keeps the numbers page identity', () => {
    expect(pageIdentity(iosWalkableKeys(returned))).toBe(
      pageIdentity(iosWalkableKeys(numbers)),
    )
  })

  test('excludes the hide control by its Japanese name', () => {
    const localized = source('pro-english-letters').replace(
      'name="Hide keyboard"',
      'name="キーボードを非表示"',
    )
    expect(iosKeyboardGrid(localized)).toEqual(letters)
  })

  test.each(pages)('%s assigns no slots to iPad controls', (_, keys) => {
    const controls = ['tab', 'caps-lock', 'Hide keyboard', 'Undo', 'Redo']
    expect(
      keys.map(({id}) => id).filter((id) => controls.includes(id)),
    ).toEqual([])
    expect(keys.map(({slot}) => slot)).toEqual(keys.map((_, index) => index))
  })

  test.each([
    {keys: numbers, target: 'symbols'},
    {keys: symbols, target: 'numbers'},
  ])(
    'keeps both switches to $target and both more keys distinct',
    ({keys, target}) => {
      const switches = iosWalkableKeys(keys).filter(({id}) =>
        ['shift', target, 'more'].includes(id),
      )
      expect(switches.map(({id, label}) => [id, label])).toEqual([
        ['shift', target],
        [target, target],
        ['more', 'letters'],
        ['more', 'letters'],
      ])
      expect(new Set(switches.map(({slot}) => slot)).size).toBe(4)
    },
  )

  test('shift changes comma and period to exclamation and question marks', () => {
    const punctuation = (keys: typeof letters) =>
      iosWalkableKeys(keys)
        .map(({id}) => id)
        .filter((id) => [',', '.', '!', '?'].includes(id))
    expect(punctuation(letters)).toEqual([',', '.'])
    expect(punctuation(uppercase)).toEqual(['!', '?'])
  })

  test.each(pages)('%s keeps one space key outside the walk', (_, keys) =>
    expectSingleSpace(keys),
  )

  test('a walk that meets the numbers page before and after iOS moves Undo and Redo completes', async () => {
    // The first numbers read holds Undo and Redo in other places than every later one, as in the recorded Pro sources
    // 102 and 251. Numbering keys with them in place gave the page two identities and the walk never settled.
    const {session, state} = simulator('english-letters', {
      extra: {
        'english-letters': source('pro-english-letters'),
        'english-uppercase': source('pro-english-uppercase'),
        'english-numbers': source('pro-english-numbers'),
        'english-symbols': source('pro-english-symbols'),
      },
    })
    const read = session.source
    let visits = 0
    let on = state.page
    session.source = async () => {
      const shown = await read()
      if (state.page === 'english-numbers' && on !== state.page) {
        visits++
      }
      on = state.page
      return state.page === 'english-numbers' && visits > 1
        ? source('pro-english-numbers-returned')
        : shown
    }
    const map = await walkKeyboard(iosKeyboardWalk(session))
    expect(map.pages.map(({name}) => name).sort()).toEqual([
      'english letters',
      'english numbers',
      'english symbols',
      'english uppercase',
    ])
  })
})

describe('Romaji letters on iOS 26.2', () => {
  // Probe run 48900721202: iOS 26.2 names the emoji key `emoji` and puts it between `more` and space.
  const keys = iosKeyboardGrid(
    readFileSync(
      new URL('../fixtures/ios-26-romaji-letters.xml', import.meta.url),
      'utf8',
    ),
  )

  test('keeps its identity while a composition is open and the space key reads 次候補', () => {
    const source = readFileSync(
      new URL('../fixtures/ios-26-romaji-letters.xml', import.meta.url),
      'utf8',
    )
    const composingSource = source.replace(
      'name="space" label=" "',
      'name="space" label="次候補"',
    )
    expect(composingSource).not.toBe(source)
    expect(
      pageIdentity(iosWalkableKeys(iosKeyboardGrid(composingSource))),
    ).toBe(pageIdentity(iosWalkableKeys(keys)))
  })

  test('leaves out the emoji key and the space key', () => {
    expect(iosWalkableKeys(keys).map(({id}) => id)).toEqual(
      'q w e r t y u i o p a s d f g h j k l ー shift z x c v b n m more'.split(
        ' ',
      ),
    )
  })
})

describe('the space key', () => {
  test.each(
    [...Object.entries(xml), ...Object.entries(dumped)].filter(
      ([page]) => page !== 'kana-letters',
    ),
  )('%s keeps one space key outside the walk (%#)', (_, source) =>
    expectSingleSpace(iosKeyboardGrid(source)),
  )

  const identity = (source: string) =>
    pageIdentity(iosWalkableKeys(iosKeyboardGrid(source)))

  test('English letters keep their identity when iOS reloads the keyboard and the space key reads " "', () => {
    // dump5 en-US: source 242 is the last read with `space`; from source 244 on, after a reload, it reads " ".
    expect(identity(dumped['english-letters-reloaded'])).toBe(
      identity(dumped['english-letters-space']),
    )
  })

  test('Romaji uppercase keeps its identity whether the space key reads 半角空白 or 全角空白', () => {
    // dump5 ja-JP stranded.json: the walker held uppercase Romaji as two pages that differ only in the space key.
    expect(identity(dumped['romaji-uppercase-fullwidth'])).toBe(
      identity(dumped['romaji-uppercase-halfwidth']),
    )
  })

  test('a walk that meets English letters before and after iOS reloads the keyboard completes', async () => {
    // iOS reloads the keyboard during the walk, as in dump5 en-US between sources 242 and 244. The sources before
    // read the space key as `space`, every one after as " ".
    const {session, state} = simulator('english-letters', {
      extra: {
        'english-letters': dumped['english-letters-reloaded'],
        'english-uppercase': dumped['english-uppercase-reloaded'],
        'english-numbers': dumped['english-numbers-reloaded'],
        'english-symbols': dumped['english-symbols-reloaded'],
      },
    })
    const source = session.source
    session.source = async () => {
      const shown = await source()
      return state.taps.length < 3 && state.page === 'english-letters'
        ? dumped['english-letters-space']
        : shown
    }
    const map = await walkKeyboard(iosKeyboardWalk(session))
    expect(map.pages.map(({name}) => name).sort()).toEqual([
      'english letters',
      'english numbers',
      'english symbols',
      'english uppercase',
    ])
    expect(state.page).toBe('english-letters')
  })
})

describe(walkIosKeyboard.name, () => {
  test('restores iPad auto-capitals after the first delete is ignored', async () => {
    const {session, state} = simulator('ipad-auto', {
      ignoreFirstIpadDeleteOnRestore: true,
    })
    const {pages} = await walkIosKeyboard(session)
    const identities = ipadPages.map((page) =>
      pageIdentity(iosWalkableKeys(iosKeyboardGrid(xml[page]))),
    )
    expect(pages.map(({id}) => id).sort()).toEqual(identities.sort())
    expect(state.page).toBe('ipad-auto')
    expect(state.ignoredDeletes).toBe(1)
  })

  test('walks both iPad capitals pages and restores auto-capitals', async () => {
    const {session, state} = simulator('ipad-auto')
    const identity = (page: Page) =>
      pageIdentity(iosWalkableKeys(iosKeyboardGrid(xml[page])))
    const identities = ipadPages.map(identity)
    const {pages} = await walkIosKeyboard(session)
    expect(pages.map(({id}) => id).sort()).toEqual([...identities].sort())
    for (const [name, typed] of [
      ['ipad-auto', ','],
      ['ipad-manual', '!'],
    ] as const) {
      const page = pages.find(({id}) => id === identity(name))
      const key = page?.keys.find(({slot}) => slot === 29)
      expect(key?.effect === 'types' && key.typed).toBe(typed)
    }
    expect(state.page).toBe('ipad-auto')
    expect(state.text).toBe('')
  })

  test('fails, naming the key, when a key typed nothing and stayed on its page', async () => {
    // Every key on the English and Romaji pages types or changes the page, so a key that did neither had its taps swallowed.
    const {session} = simulator('english-letters')
    const tapAt = session.tapAt
    session.tapAt = async (x, y) => {
      const q = iosKeyboardGrid(await session.source()).find(
        ({id}) => id === 'q',
      )
      if (q && q.center[0] === x && q.center[1] === y) {
        return
      }
      await tapAt(x, y)
    }
    await expect(walkIosKeyboard(session)).rejects.toThrow(
      'iOS typed nothing and stayed on english letters for the "q" key',
    )
  })
})

describe(typeIosText.name, () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'thumbjar-ios-type-'))
  })

  afterEach(() => {
    rmSync(directory, {recursive: true, force: true})
  })

  /** A map of the Romaji keyboard, cached in `directory` as a run's key map stage caches it. */
  async function cachedMap(): Promise<KeyMap> {
    const {session} = simulator('romaji-letters', {
      // As on a device: 顔文字 types ^_^ as its first candidate.
      candidates: {顔文字: ['^_^', '^ ^']},
    })
    const walked = await walkIosKeyboard(session)
    const runtime = 'iOS-26-2'
    const deviceType = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17'
    const cacheFile = join(
      directory,
      `${runtime}.thumbjar-keys-v5-${deviceType}-ja-JP-romaji.json`,
    )
    const map = {
      ...walked,
      keyboard: 'ja-JP',
      layout: 'romaji',
      runtime,
      deviceType,
      cacheFile,
    }
    writeKeyMap(cacheFile, map)
    return map
  }

  /** `map` typing `text` into the keyboard `live` shows, as a `type` step does. */
  function typeThrough(
    live: IosTypingSession,
    map: KeyMap,
    text: string,
  ): Promise<unknown> {
    return typeIosText(
      live,
      map,
      text,
      () => {},
      () => {
        invalidateKeyMap(map.cacheFile, directory)
      },
    ).catch((error: unknown) => error)
  }

  /** A keyboard on `start` whose taps go through `tapAt`, with the field's text as its input. */
  function liveKeyboard(
    start: string,
    extra: Record<string, string> = {},
    tapAt?: IosTypingSession['tapAt'],
  ): IosTypingSession {
    const {session} = simulator(start, {extra})
    return {
      source: () => session.source(),
      tapAt: tapAt ?? ((x, y) => session.tapAt(x, y)),
      input: async () => ({
        text: await session.fieldValue(),
        events: [],
        keydowns: [],
      }),
      composing: () => session.composing(),
    }
  }

  test.each([' ', 'q', ' ab', 'qab'])(
    'keeps the map when the field disappears on the first keydown of %j',
    async (text) => {
      const map = await cachedMap()
      const key = text.charAt(0)
      let taps = 0
      let reads = 0
      let sources = 0
      const live = liveKeyboard('romaji-letters', {}, () => {
        taps++
        return Promise.resolve()
      })
      live.source = () => {
        if (!taps) {
          return Promise.resolve(xml['romaji-letters'])
        }
        sources++
        return Promise.resolve('<App/>')
      }
      live.input = () => {
        if (taps) {
          reads++
        }
        return Promise.resolve({
          text: '',
          events: [],
          keydowns: taps ? [{key, keyCode: 229, isComposing: false}] : [],
        })
      }
      const result = await typeThrough(live, map, text)
      if (text.length > 1) {
        expect(result).toBeInstanceOf(Error)
        expect(result).not.toBeInstanceOf(StaleKeyMapError)
        expect((result as Error).message).toContain(
          `received ${JSON.stringify(key)} but recorded no input for it. Did not type "ab"`,
        )
      } else {
        expect(result).toBeUndefined()
      }
      expect(taps).toBe(1)
      expect(reads).toBe(10)
      expect(sources).toBe(key === ' ' ? 0 : 10)
      expect(existsSync(map.cacheFile!)).toBe(true)
    },
  )

  test.each(['q', 'w'])(
    'keydown %j does not excuse a mismatched insertion on the last read',
    async (key) => {
      const map = await cachedMap()
      let reads = 0
      const live = liveKeyboard('romaji-letters')
      live.input = () =>
        Promise.resolve({
          text: reads++ === 10 ? 'w' : '',
          events: [],
          keydowns: reads > 1 ? [{key, keyCode: 229, isComposing: false}] : [],
        })
      expect(await typeThrough(live, map, 'q')).toBeInstanceOf(StaleKeyMapError)
      expect(existsSync(map.cacheFile!)).toBe(false)
    },
  )

  test('removes the cached map when the keyboard on screen is not a page of the map', async () => {
    const map = await cachedMap()
    const error = await typeThrough(
      liveKeyboard('changed', {
        changed: xml['romaji-letters'].replaceAll('"q"', '"ä"'),
      }),
      map,
      'q',
    )
    expect(error).toBeInstanceOf(StaleKeyMapError)
    expect((error as Error).message).not.toContain('Gboard')
    expect(existsSync(map.cacheFile!)).toBe(false)
  })

  test('removes the cached map when a key the map says types something types nothing', async () => {
    const map = await cachedMap()
    const error = await typeThrough(
      liveKeyboard('romaji-letters', {}, () => Promise.resolve()),
      map,
      'q',
    )
    expect(error).toBeInstanceOf(StaleKeyMapError)
    expect((error as Error).message).not.toContain('Gboard')
    expect(existsSync(map.cacheFile!)).toBe(false)
  })

  test('keeps the cached map when it has no key for a character and fits the keyboard on screen', async () => {
    const map = await cachedMap()
    const error = await typeThrough(liveKeyboard('romaji-letters'), map, '😀')
    expect(error).toBeInstanceOf(KeyUnavailableError)
    expect(error).not.toBeInstanceOf(StaleKeyMapError)
    expect(existsSync(map.cacheFile!)).toBe(true)
  })
})

describe(iosLayout.name, () => {
  test.each<[Page, string]>([
    ['romaji-letters', 'romaji'],
    ['romaji-uppercase', 'romaji'],
    ['romaji-numbers', 'romaji'],
    ['romaji-symbols', 'romaji'],
    ['english-letters', 'english'],
    ['english-uppercase', 'english'],
    ['english-numbers', 'english'],
    ['english-symbols', 'english'],
    ['kana-letters', 'kana'],
  ])('%s is %s', (page, layout) => {
    expect(iosLayout(iosKeyboardGrid(xml[page]))).toBe(layout)
  })

  test('is unknown without a fingerprint', () => {
    expect(iosLayout([])).toBeUndefined()
    expect(iosLayout([{id: 'more', label: 'abc', slot: 0}])).toBeUndefined()
  })
})

describe('keyboard switching tip', () => {
  const fixture = (name: string) =>
    readFileSync(
      new URL(`../fixtures/ios-${name}.xml`, import.meta.url),
      'utf8',
    )
  const tip = fixture('ipad-pro-japanese-tip')
  const letters = fixture('ipad-pro-japanese-after-tip')
  const numbers = xml['romaji-numbers']
  const button = [417, 1174]
  const deletion = [790, 964]

  function script(...pages: string[]) {
    const taps: number[][] = []
    const session: IosKeyboardSession = {
      ...simulator('romaji-letters').session,
      source() {
        return Promise.resolve(pages.shift() ?? letters)
      },
      tapAt(x, y) {
        taps.push([x, y])
        return Promise.resolve()
      },
    }
    return {walk: iosKeyboardWalk(session), taps, session}
  }

  test('dismisses a mid-walk tip and taps at the newly read key center', async () => {
    const moved = letters.replace(
      'name="q" label="q" x="88"',
      'name="q" label="q" x="108"',
    )
    const {walk, taps} = script(numbers, tip, moved)
    await walk.tap((await walk.read()).keys.find(({id}) => id === 'more')!)
    await walk.tap((await walk.read()).keys.find(({id}) => id === 'q')!)
    expect(taps).toEqual([[25, 775], button, [141, 964]])
  })

  test('waits through two more reads of the same sheet without tapping again', async () => {
    const {walk, taps} = script(tip, tip, tip, letters)
    expect((await walk.read()).name).toBe('romaji letters')
    expect(taps).toEqual([button])
  })

  test('rejects a recurrence on a walk read after reset confirmed dismissal', async () => {
    const {walk, taps} = script(
      tip,
      letters,
      letters,
      letters,
      letters,
      letters,
      ...Array<string>(10).fill(letters),
      tip,
    )
    await walk.reset()
    await expect(walk.read()).rejects.toThrow(
      /keyboard switching tip again on read 16 of the key-map walk, after it was dismissed on read 1\./,
    )
    expect(taps).toEqual([button, deletion])
  })

  test('ignores Continue outside the sheet without spending the dismissal', async () => {
    const {walk, taps} = script(fixture('non-tip-continue'), tip, letters)
    await walk.read()
    expect(taps).toEqual([])
    await walk.read()
    expect(taps).toEqual([button])
  })

  test('does not tap an unrelated Continue during layout selection', async () => {
    const unrelated = fixture('non-tip-continue')
    const {session, taps} = script(unrelated, unrelated)
    await selectIosLayout(session, 'romaji', 3)
    expect(taps).toEqual([])
  })

  test('rejects a tip that returns while layout selection settles', async () => {
    const {session, taps} = script(tip, tip, letters, tip, tip)
    await expect(selectIosLayout(session, 'romaji', 3)).rejects.toThrow(
      /keyboard switching tip again/,
    )
    expect(taps).toEqual([button])
  })

  test('names no keyboards when the tip returns before any globe tap', async () => {
    const {session} = script(tip, tip, letters, tip, tip)
    await expect(selectIosLayout(session, 'english', 3)).rejects.toThrow(
      /^iOS showed its keyboard switching tip again after 0 globe taps\.$/,
    )
  })

  test('matches the iPhone sheet independently of button language', async () => {
    const {walk, taps} = script(
      fixture('tips-ja').replaceAll('続ける', 'Weiter'),
      letters,
    )
    await walk.read()
    expect(taps).toEqual([[201, 829]])
  })

  test('ignores an editable panel and a sheet in another window', async () => {
    const editable = tip.replace('enabled="false"', 'enabled="true"')
    const separate = tip.replace(
      '<XCUIElementTypeKeyboard ',
      '</XCUIElementTypeWindow><XCUIElementTypeWindow><XCUIElementTypeKeyboard ',
    )
    const {walk, taps} = script(editable, `<AppiumAUT>${separate}</AppiumAUT>`)
    await walk.read()
    await walk.read()
    expect(taps).toEqual([])
  })

  test('dismisses a tip while settling reset before tapping more', async () => {
    const {walk, taps} = script(numbers, numbers, tip, tip, numbers, numbers)
    await walk.reset()
    expect(taps).toEqual([button, [25, 775], deletion])
  })

  test('dismisses a tip during the change after a reset tap', async () => {
    const {walk, taps} = script(numbers, numbers, numbers, tip, tip, letters)
    await walk.reset()
    expect(taps).toEqual([[25, 775], button, deletion])
  })

  test('does not retap a reset step when the sheet comes late in the reads', async () => {
    // The tip is the last of the ten reads after the tap; the switch lands in the fresh reads after the dismissal.
    const {walk, taps} = script(
      ...Array<string>(11).fill(numbers),
      tip,
      numbers,
      numbers,
      numbers,
      numbers,
      letters,
      letters,
    )
    await walk.reset()
    expect(taps).toEqual([[25, 775], button, deletion])
  })

  test('fails without a retap when the page never changes after the sheet went', async () => {
    // A swallowed tap is not tapped again: the key could still be switching.
    const {walk, taps} = script(
      numbers,
      numbers,
      numbers,
      tip,
      ...Array<string>(12).fill(numbers),
      letters,
    )
    await expect(walk.reset()).rejects.toThrow(
      /keyboard switching tip during the reads after tapping 文字 on numbers, and the page did not change/,
    )
    expect(taps).toEqual([[25, 775], button])
  })

  test('does not retap a reset step whose switch lands after the sheet went', async () => {
    const {walk, taps} = script(
      numbers,
      numbers,
      numbers,
      tip,
      numbers,
      numbers,
      numbers,
      letters,
      letters,
    )
    await walk.reset()
    expect(taps).toEqual([[25, 775], button, deletion])
  })
})

describe(iosKeyboardWalk.name, () => {
  test('reads the walkable keys, the field and a page name', async () => {
    const {session, state} = simulator('romaji-numbers')
    state.text = 'x'
    const backend = iosKeyboardWalk(session)
    const page = await backend.read()
    expect(page.name).toBe('romaji numbers')
    expect(page.text).toBe('x')
    expect(page.keys.map(({id}) => id)).toEqual(walkable('romaji-numbers'))
    for (const [start, name] of [
      ['romaji-letters', 'romaji letters'],
      ['romaji-uppercase', 'romaji uppercase'],
      ['english-symbols', 'english symbols'],
      ['kana-letters', 'kana letters'],
    ] as const) {
      expect(
        (await iosKeyboardWalk(simulator(start).session).read()).name,
      ).toBe(name)
    }
  })

  test('fails after ten reads behind a persistent quick-switch tip', async () => {
    const {session, state} = simulator('romaji-letters', {tipLag: 10})
    state.tip = true
    await expect(iosKeyboardWalk(session).read()).rejects.toThrow(
      /kept showing.*tip.*続ける/,
    )
    expect(state.taps).toEqual(['続ける'])
  })

  test('taps the center of a key from the last read', async () => {
    const {session, state} = simulator('english-letters')
    const backend = iosKeyboardWalk(session)
    const {keys} = await backend.read()
    await backend.tap(keys.find(({id}) => id === 'more')!)
    expect(state.page).toBe('english-numbers')
    await backend.tap(keys.find(({id}) => id === 'q')!)
    // The tap goes where the key was read, as the backend has not read the numbers page.
    expect(state.taps).toEqual(['more', '1'])
  })

  test('reset dismisses the tip, returns to the letters and clears the field', async () => {
    const {session, state} = simulator('romaji-symbols')
    state.tip = true
    state.text = '€'
    await iosKeyboardWalk(session).reset()
    expect([state.page, state.text, state.tip]).toEqual([
      'romaji-letters',
      '',
      false,
    ])
    expect(state.taps).toEqual(['続ける', 'more', 'delete'])

    const upper = simulator('english-uppercase')
    await iosKeyboardWalk(upper.session).reset()
    expect(upper.state.page).toBe('english-letters')
    expect(upper.state.taps).toEqual(['shift', 'delete'])

    const letters = simulator('kana-letters')
    letters.state.text = 'か'
    await iosKeyboardWalk(letters.session).reset()
    expect(letters.state.taps).toEqual(['delete'])
    expect(letters.state.clears).toBe(1)
  })

  test('reset waits for the tip to go before reading the keys', async () => {
    const {session, state} = simulator('english-numbers', {tipLag: 2})
    state.tip = true
    await iosKeyboardWalk(session).reset()
    expect(state.page).toBe('english-letters')
    expect(state.taps).toEqual(['続ける', 'more', 'delete'])
  })

  test('reset waits for each switch to land before the next', async () => {
    const {session, state} = simulator('english-symbols', {keyLag: 2})
    await iosKeyboardWalk(session).reset()
    expect(state.page).toBe('english-letters')
    expect(state.taps).toEqual(['more', 'delete'])
  })

  test('reset fails when the keyboard goes away after a switch', async () => {
    let tapped = false
    const session: IosKeyboardSession = {
      source: () =>
        Promise.resolve(tapped ? '<AppiumAUT/>' : xml['english-numbers']),
      tapAt: () => {
        tapped = true
        return Promise.resolve()
      },
      fieldValue: () => Promise.resolve(''),
      clearField: () => Promise.resolve(),
      composing: () => Promise.resolve(false),
    }
    await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(
      'iOS did not change its keyboard page after tapping letters on numbers; it showed no keyboard.',
    )
  })

  test('reset ignores a page that shows for one read after a switch', async () => {
    const after = [
      xml['english-uppercase'],
      xml['english-letters'],
      xml['english-letters'],
    ]
    let taps = 0
    let reads = 0
    const session: IosKeyboardSession = {
      source: () =>
        Promise.resolve(
          taps === 0
            ? xml['english-numbers']
            : after[Math.min(reads++, after.length - 1)]!,
        ),
      tapAt: () => {
        taps++
        return Promise.resolve()
      },
      fieldValue: () => Promise.resolve(''),
      clearField: () => Promise.resolve(),
      composing: () => Promise.resolve(false),
    }
    await iosKeyboardWalk(session).reset()
    expect(taps).toBe(2)
  })

  test('reset turns off the shift a clear turned on', async () => {
    const {session, state} = simulator('english-letters', {clearShifts: true})
    state.text = 'x'
    await iosKeyboardWalk(session).reset()
    expect([state.page, state.text]).toEqual(['english-letters', ''])
    expect(state.taps).toEqual(['shift', 'delete'])
  })

  test('reset waits for a lagging clear and the shift it turns on', async () => {
    const {session, state} = simulator('english-letters', {
      clearShifts: true,
      clearLag: 2,
    })
    state.text = 'x'
    await iosKeyboardWalk(session).reset()
    expect([state.page, state.text]).toEqual(['english-letters', ''])
    expect(state.taps).toEqual(['shift', 'delete'])
  })

  test('reset taps delete without clearing an already empty field', async () => {
    const {session, state} = simulator('english-letters', {
      clearShifts: true,
      clearLag: 5,
    })
    await iosKeyboardWalk(session).reset()
    for (let read = 0; read < 10; read++) {
      await session.source()
    }
    expect(state.clears).toBe(0)
    expect(state.taps).toEqual(['delete'])
    expect(state.page).toBe('english-letters')
  })

  test('reset refuses to delete text that appeared while switching to letters', async () => {
    const {session, state} = simulator('english-uppercase')
    const tap = session.tapAt
    session.tapAt = async (x, y) => {
      await tap(x, y)
      state.text = 'x'
    }
    await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(
      'not empty before tapping delete',
    )
    expect(state.taps).toEqual(['shift'])
  })

  test('reset rejects text after delete', async () => {
    const {session, state} = simulator('english-letters')
    const tap = session.tapAt
    session.tapAt = async (x, y) => {
      await tap(x, y)
      state.text = 'x'
    }
    await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(
      'not empty after tapping delete',
    )
    expect(state.taps).toEqual(['delete'])
  })

  test('reset requires delete on the settled letters page', async () => {
    const {session, state} = simulator('ipad-letters', {
      extra: {
        'ipad-letters': xml['ipad-letters'].replace('name="delete"', 'name=""'),
      },
    })
    await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(
      'no delete key on english letters',
    )
    expect(state.taps).toEqual([])
  })

  test.each([
    [xml['romaji-uppercase'], 'romaji uppercase'],
    [xml['english-numbers'], 'english numbers'],
    [xml['english-symbols'], 'english symbols'],
    [unknown('ä'), 'unknown letters'],
    ['<App/>', 'no keyboard'],
  ])(
    'reset rejects an invalid landing after delete (%#)',
    async (source, description) => {
      const {session, state} = simulator('ipad-letters', {
        extra: {'ipad-auto': source},
      })
      await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(
        `after tapping delete; it shows ${description}`,
      )
      expect(state.taps).toEqual(['delete'])
    },
  )

  test('reset never retries delete on unchanged iPhone letters', async () => {
    const {session, state} = simulator('english-letters')
    await iosKeyboardWalk(session).reset()
    expect(state.taps).toEqual(['delete'])
  })

  test('reset stops after two deletes on unchanged iPad letters', async () => {
    const {session, state} = simulator('ipad-letters', {keyLag: 100})
    await iosKeyboardWalk(session).reset()
    expect(state.taps).toEqual(['delete', 'delete'])
  })

  test.each([
    ['text', 'not empty before tapping delete'],
    ['composition', 'open composition before tapping delete'],
  ])('reset refuses a retry when %s appears', async (change, message) => {
    const {session, state} = simulator('ipad-letters', {keyLag: 100})
    // The change lands after the first delete's checks and before the retry's.
    const composing = session.composing
    session.composing = () => {
      if (state.taps.length === 1) {
        if (change === 'text') {
          state.text = 'x'
        } else {
          state.events.push({type: 'compositionstart'})
        }
      }
      return composing()
    }
    await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(message)
    expect(state.taps).toEqual(['delete'])
  })

  test.each([1, 2, 5, 12])(
    'reset taps delete once and waits out %i lagged reads',
    async (keyLag) => {
      const {session, state} = simulator('ipad-letters', {keyLag})
      const walk = iosKeyboardWalk(session)
      await walk.reset()
      expect(state.page).toBe('ipad-auto')
      expect((await walk.read()).name).toBe('english uppercase')
      expect(state.taps).toEqual(['delete'])
    },
  )

  test('reset fails when the field does not clear', async () => {
    const {session, state} = simulator('english-letters')
    state.text = 'x'
    session.clearField = () => Promise.resolve()
    await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(
      'iOS did not clear the field; it still shows "x".',
    )
    expect(state.taps).toEqual([])
  })

  test('reset fails on the letters of an unknown keyboard', async () => {
    const {session} = simulator('ä', {extra: {ä: unknown('ä')}})
    await expect(iosKeyboardWalk(session).reset()).rejects.toThrow(
      'iOS did not return to the letters of a known keyboard; it shows unknown letters (ä w e r t y).',
    )
  })

  test('walks Romaji letters, uppercase, numbers and symbols', async () => {
    const {session, state} = simulator('romaji-letters')
    const map = await walkKeyboard(iosKeyboardWalk(session))
    const id = (page: Page) =>
      pageIdentity(iosWalkableKeys(iosKeyboardGrid(xml[page])))
    expect(map.pages.map(({name}) => name).sort()).toEqual([
      'romaji letters',
      'romaji numbers',
      'romaji symbols',
      'romaji uppercase',
    ])
    const page = (name: Page) => map.pages.find((page) => page.id === id(name))!
    const edge = (from: Page, key: string) => {
      const {
        id: _id,
        label: _label,
        slot: _slot,
        center: _center,
        ...effect
      } = page(from).keys.find(({id}) => id === key)! as ClassifiedKey & {
        center?: unknown
      }
      return effect
    }
    expect(edge('romaji-letters', 'more')).toEqual({
      effect: 'edge',
      to: [id('romaji-numbers')],
    })
    expect(edge('romaji-letters', 'shift')).toEqual({
      effect: 'edge',
      to: [id('romaji-uppercase')],
    })
    expect(edge('romaji-numbers', 'shift')).toEqual({
      effect: 'edge',
      to: [id('romaji-symbols')],
    })
    expect(edge('romaji-symbols', 'more')).toEqual({
      effect: 'edge',
      to: [id('romaji-letters')],
    })
    expect(edge('romaji-uppercase', 'Q')).toEqual({
      effect: 'types',
      typed: 'Q',
    })
    expect(edge('romaji-numbers', 'アンパサンド')).toEqual({
      effect: 'types',
      typed: '&',
    })
    expect(edge('romaji-numbers', '顔文字')).toEqual({effect: 'inert'})
    expect(
      routeToCharacter(map.pages, id('romaji-letters'), '€').map(({id}) => id),
    ).toEqual(['more', 'shift', '€'])
    expect(state.page).toBe('romaji-letters')
    expect(state.text).toBe('')
  })
})

describe('an open composition', () => {
  // Romaji composes what it types. 顔文字 types ^_^ as a list of candidates and opens the letters, as on iOS 18.3.
  const options = {composes: true, candidates: {顔文字: ['^_^', '^ ^']}}

  async function tap(session: IosKeyboardSession, id: string) {
    const key = iosKeyboardGrid(await session.source()).find(
      (key) => key.id === id,
    )!
    await session.tapAt(...key.center)
  }

  test('the simulated keyboard writes it back after a clear', async () => {
    const {session, state} = simulator('romaji-letters', options)
    await tap(session, 'q')
    expect(await session.source()).toBe(composing(xml['romaji-letters']))
    await session.clearField()
    expect(state.text).toBe('')
    expect(await session.source()).toBe(composing(xml['romaji-letters']))
    await tap(session, 'w')
    expect(state.text).toBe('qw')
    await tap(session, 'more')
    expect(await session.source()).toBe(xml['romaji-numbers'])
    await tap(session, '1')
    await session.clearField()
    await tap(session, 'Return')
    expect(state.text).toBe('1')
    expect(await session.source()).toBe(xml['romaji-numbers'])
  })

  test('the simulated keyboard types candidates on space and shift', async () => {
    const {session, state} = simulator('romaji-numbers', options)
    await tap(session, '顔文字')
    expect([state.page, state.text]).toEqual(['romaji-letters', '^_^'])
    await session.clearField()
    await tap(session, '次候補')
    expect([state.page, state.text]).toEqual(['romaji-letters', '^_^'])
    await session.clearField()
    await tap(session, 'shift')
    expect([state.page, state.text]).toEqual(['romaji-letters', '^ ^'])
    expect(await session.source()).toBe(xml['romaji-letters'])
  })

  test('clear commits it before emptying the field', async () => {
    const {session, state} = simulator('romaji-numbers', options)
    await tap(session, '顔文字')
    await iosKeyboardWalk(session).clear()
    expect(state.taps).toEqual(['顔文字', 'Return'])
    expect([state.text, state.composition]).toEqual(['', undefined])
    expect(await session.source()).toBe(xml['romaji-letters'])
  })

  test('reset commits it before returning to the letters', async () => {
    const {session, state} = simulator('romaji-letters', options)
    await tap(session, 'more')
    await tap(session, '1')
    await iosKeyboardWalk(session).reset()
    expect(state.taps).toEqual(['more', '1', 'Return', 'more', 'delete'])
    expect([state.page, state.text, state.composition]).toEqual([
      'romaji-letters',
      '',
      undefined,
    ])
  })

  test('fails when Return leaves it open', async () => {
    const {session, state} = simulator('romaji-letters', options)
    await tap(session, 'q')
    const tapAt = session.tapAt
    session.tapAt = async (x, y) => {
      await tapAt(x, y)
      state.composition ??= {text: 'q', shown: 0, marked: 1}
      state.events.push({type: 'compositionstart'})
    }
    await expect(iosKeyboardWalk(session).clear()).rejects.toThrow(
      'iOS kept its composition open after tapping Return; it shows romaji letters (q w e r t y).',
    )
    expect(state.taps).toEqual(['q', 'Return'])
    expect(state.clears).toBe(0)
  })

  test('the walk closes it before tapping on', async () => {
    const {session, state} = simulator('romaji-letters', options)
    const map = await walkKeyboard(iosKeyboardWalk(session))
    const keys = (name: string) =>
      map.pages.find((page) => page.name === name)!.keys
    expect(map.pages.map(({name}) => name).sort()).toEqual([
      'romaji letters',
      'romaji numbers',
      'romaji symbols',
      'romaji uppercase',
    ])
    const typed = (name: string, id: string) => {
      const key = keys(name).find((key) => key.id === id)!
      return key.effect === 'types' ? key.typed : key.effect
    }
    expect(typed('romaji letters', 'w')).toBe('w')
    expect(typed('romaji numbers', '1')).toBe('1')
    expect(typed('romaji numbers', '顔文字')).toBe('^_^')
    expect([state.page, state.text, state.composition]).toEqual([
      'romaji-letters',
      '',
      undefined,
    ])
  })
})

describe(selectIosLayout.name, () => {
  const cycle: Page[] = ['romaji-letters', 'kana-letters', 'english-letters']

  test('stays on a layout that already matches', async () => {
    const {session, state} = simulator('romaji-letters', {cycle})
    await selectIosLayout(session, 'romaji', 3)
    expect(state.taps).toEqual([])
  })

  test('taps the globe until the layout matches', async () => {
    const {session, state} = simulator('romaji-letters', {cycle})
    await selectIosLayout(session, 'english', 3)
    expect(state.page).toBe('english-letters')
    expect(state.taps).toEqual(['globe', 'globe'])
  })

  test('reads until two reads agree after a globe tap', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle,
      globeLag: 1,
    })
    await selectIosLayout(session, 'kana', 3)
    expect(state.page).toBe('kana-letters')
    expect(state.taps).toEqual(['globe'])
  })

  test('waits for a globe switch that lags the settle before tapping again', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle,
      globeLag: 3,
    })
    await selectIosLayout(session, 'english', 3)
    expect(state.page).toBe('english-letters')
    expect(state.taps).toEqual(['globe', 'globe'])
  })

  test('fails without tapping again when a globe tap changes nothing', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle: ['romaji-letters'],
    })
    await expect(selectIosLayout(session, 'english', 3)).rejects.toThrow(
      'iOS did not change its keyboard page after tapping the globe on romaji letters; it showed romaji letters (q w e r t y).',
    )
    expect(state.taps).toEqual(['globe'])
  })

  test('fails without tapping again when a globe tap lands on a keyboard with the same keys', async () => {
    const {session, state} = simulator('english-letters', {
      cycle: ['english-letters', 'second-english', 'romaji-letters'],
      extra: {'second-english': xml['english-letters']},
      globeLag: 2,
    })
    await expect(selectIosLayout(session, 'romaji', 3)).rejects.toThrow(
      'iOS did not change its keyboard page after tapping the globe on english letters; it showed english letters (q w e r t y).',
    )
    expect(state.taps).toEqual(['globe'])
  })

  test('waits for keys that lag the keyboard the globe names before tapping again', async () => {
    // The globe names the next keyboard for three reads before the keys behind it change.
    const named = xml['romaji-letters'].replace(
      'value="日本語かな"',
      'value="English (Japan)"',
    )
    let taps = 0
    let reads = 0
    const session: IosKeyboardSession = {
      source: () =>
        Promise.resolve(
          taps === 0
            ? xml['romaji-letters']
            : reads++ < 3
              ? named
              : xml['kana-letters'],
        ),
      tapAt: () => {
        taps++
        return Promise.resolve()
      },
      fieldValue: () => Promise.resolve(''),
      clearField: () => Promise.resolve(),
      composing: () => Promise.resolve(false),
    }
    await selectIosLayout(session, 'kana', 3)
    expect(taps).toBe(1)
  })

  test('waits past a space key rename for the keyboard the globe tap switches to', async () => {
    // iOS relabels the space key in place, so English letters read with " " for three reads before Romaji shows.
    const renamed = xml['english-letters'].replace(
      'name="space" label="space"',
      'name=" " label=" "',
    )
    let taps = 0
    let reads = 0
    const session: IosKeyboardSession = {
      source: () =>
        Promise.resolve(
          taps === 0
            ? xml['english-letters']
            : reads++ < 3
              ? renamed
              : xml['romaji-letters'],
        ),
      tapAt: () => {
        taps++
        return Promise.resolve()
      },
      fieldValue: () => Promise.resolve(''),
      clearField: () => Promise.resolve(),
      composing: () => Promise.resolve(false),
    }
    await selectIosLayout(session, 'romaji', 3)
    expect(taps).toBe(1)
  })

  test('dismisses the quick-switch tip the first globe tap shows', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle,
      tipOnFirstGlobe: true,
    })
    await selectIosLayout(session, 'kana', 3)
    expect(state.page).toBe('kana-letters')
    expect(state.taps).toEqual(['globe', '続ける', 'globe'])
  })

  test('reads until two reads agree on the page a globe tap shows', async () => {
    const after = [xml['english-letters'], xml['kana-letters']]
    let taps = 0
    let reads = 0
    const session: IosKeyboardSession = {
      source: () =>
        Promise.resolve(
          taps === 0
            ? xml['romaji-letters']
            : after[Math.min(reads++, after.length - 1)]!,
        ),
      tapAt: () => {
        taps++
        return Promise.resolve()
      },
      fieldValue: () => Promise.resolve(''),
      clearField: () => Promise.resolve(),
      composing: () => Promise.resolve(false),
    }
    await selectIosLayout(session, 'kana', 3)
    expect(taps).toBe(1)
  })

  test('reaches Kana through an unknown page with four Japanese keyboards enabled', async () => {
    const {session, state} = simulator('english-letters', {
      cycle: [...cycle, 'ä'],
      extra: {ä: unknown('ä')},
    })
    await selectIosLayout(session, 'kana', 4)
    expect(state.page).toBe('kana-letters')
    expect(state.taps).toEqual(['globe', 'globe', 'globe'])
  })

  test('passes keyboards it does not know on the way', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle: ['romaji-letters', 'ä', 'ö', 'ü', 'english-letters'],
      extra: {ä: unknown('ä'), ö: unknown('ö'), ü: unknown('ü')},
    })
    await selectIosLayout(session, 'english', 5)
    expect(state.page).toBe('english-letters')
    expect(state.taps).toEqual(['globe', 'globe', 'globe', 'globe'])
  })

  test('stops after a globe tap per enabled keyboard and names what it saw', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle: ['romaji-letters', 'ä', 'ö'],
      extra: {ä: unknown('ä'), ö: unknown('ö')},
    })
    await expect(selectIosLayout(session, 'english', 3)).rejects.toThrow(
      'iOS did not show the english keyboard after 3 globe taps; it showed romaji letters (q w e r t y), unknown letters (ä w e r t y), unknown letters (ö w e r t y), romaji letters (q w e r t y).',
    )
    expect(state.taps).toEqual(['globe', 'globe', 'globe'])
  })

  test('counts the globe tap the tip swallowed', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle: ['romaji-letters', 'kana-letters'],
      tipOnFirstGlobe: true,
    })
    await expect(selectIosLayout(session, 'english', 2)).rejects.toThrow(
      /^iOS did not show the english keyboard after 2 globe taps, 1 of them under its tip; it showed romaji letters \(q w e r t y\), romaji letters \(q w e r t y\), kana letters \(.*\)\.$/,
    )
    expect(state.taps).toEqual(['globe', '続ける', 'globe'])
  })

  test('dismisses the tip once and fails when it comes back', async () => {
    const {session, state} = simulator('romaji-letters', {
      cycle,
      tipOnEveryGlobe: true,
    })
    await expect(selectIosLayout(session, 'english', 3)).rejects.toThrow(
      'iOS showed its keyboard switching tip again after 2 globe taps; it showed romaji letters (q w e r t y), romaji letters (q w e r t y).',
    )
    expect(state.taps).toEqual(['globe', '続ける', 'globe'])
  })

  test('fails on a keyboard that never settles', async () => {
    let read = 0
    const session: IosKeyboardSession = {
      source: () =>
        Promise.resolve(xml[read++ % 2 ? 'romaji-letters' : 'kana-letters']),
      tapAt: () => Promise.reject(new Error('no tap expected')),
      fieldValue: () => Promise.resolve(''),
      clearField: () => Promise.resolve(),
      composing: () => Promise.resolve(false),
    }
    await expect(selectIosLayout(session, 'kana', 3)).rejects.toThrow(
      /^iOS did not settle its keyboard in 5 reads; it showed kana letters \(.*\), romaji letters \(q w e r t y\), kana letters/,
    )
  })

  test('fails without a globe', async () => {
    const source = xml['english-letters'].replace(
      /<XCUIElementTypeButton [^>]*name="次のキーボード"[^>]*>[\s\S]*?<\/XCUIElementTypeButton>/,
      '',
    )
    const session: IosKeyboardSession = {
      source: () => Promise.resolve(source),
      tapAt: () => Promise.reject(new Error('no tap expected')),
      fieldValue: () => Promise.resolve(''),
      clearField: () => Promise.resolve(),
      composing: () => Promise.resolve(false),
    }
    await expect(selectIosLayout(session, 'romaji', 3)).rejects.toThrow(
      'iOS has no next keyboard key to switch from english to romaji.',
    )
  })
})
