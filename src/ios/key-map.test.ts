import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'
import {
  pageIdentity,
  routeToCharacter,
  walkKeyboard,
  type ClassifiedKey,
} from '../key-map.ts'
import {
  iosKeyboardGrid,
  iosKeyboardWalk,
  iosLayout,
  iosWalkableKeys,
  selectIosLayout,
  type IosKeyboardSession,
} from './key-map.ts'

const PAGES = [
  'romaji-letters',
  'romaji-uppercase',
  'romaji-numbers',
  'romaji-symbols',
  'english-letters',
  'english-uppercase',
  'english-numbers',
  'english-symbols',
  'kana-letters',
] as const
type Page = (typeof PAGES)[number]

const xml = Object.fromEntries(
  PAGES.map((page) => [
    page,
    readFileSync(
      new URL(`../fixtures/ios-${page}.xml`, import.meta.url),
      'utf8',
    ),
  ]),
) as Record<Page, string>

const TIP =
  '<XCUIElementTypeButton type="XCUIElementTypeButton" name="続ける" label="続ける" x="40" y="700" width="322" height="50"/>'

/** The page with iOS's quick-switch tip over it. The source still lists the keys behind the tip. */
function withTip(source: string): string {
  return source.replace(
    /(<\/XCUIElementTypeWindow>\s*<\/XCUIElementTypeApplication>)/,
    `${TIP}$1`,
  )
}

/** English letters with `q` renamed, which no layout fingerprint matches. */
function unknown(letter: string): string {
  return xml['english-letters'].replaceAll('"q"', `"${letter}"`)
}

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
      'q w e r t y u i o p a s d f g h j k l ー shift z x c v b n m more 空白',
    ],
    [
      'romaji-uppercase',
      'Q W E R T Y U I O P A S D F G H J K L ー shift Z X C V B N M more 半角空白',
    ],
    [
      'romaji-numbers',
      '1 2 3 4 5 6 7 8 9 0 - / : @ ( ) 「 」 ¥ アンパサンド shift 。 、 ？ ！ 顔文字 more 空白',
    ],
    [
      'romaji-symbols',
      '[ ] { } # % ^ * + = _ \\ ; | < > " \' $ € shift . , ？ ！ ・ more 空白',
    ],
    [
      'english-letters',
      'q w e r t y u i o p a s d f g h j k l shift z x c v b n m more space',
    ],
    [
      'english-uppercase',
      'Q W E R T Y U I O P A S D F G H J K L shift Z X C V B N M more space',
    ],
    [
      'english-numbers',
      '1 2 3 4 5 6 7 8 9 0 - / : ; ( ) ¥ ampersand @ " shift . , ? ! \' more space',
    ],
    [
      'english-symbols',
      "[ ] { } # % ^ * + = _ \\ | ~ < > $ € £ • shift . , ? ! ' more space",
    ],
    [
      'kana-letters',
      '完了 あ か さ 逆順 た な は 　 文字 ま や ら 顔文字 わ 、',
    ],
  ])(
    '%s leaves out delete, return, emoji, the globe and dictation',
    (page, ids) => {
      expect(walkable(page)).toEqual(ids.split(' '))
    },
  )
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

/**
 * A simulated iPhone over the captured pages. A tap is matched to a key by its center on the page on screen.
 * Each page's transitions follow the measured keyboard: `more` toggles letters and numbers, `shift` toggles
 * letters and uppercase and numbers and symbols, a capital letter types and returns to the letters, and the
 * globe moves through `cycle`.
 */
function simulator(
  start: string,
  {
    cycle = [] as string[],
    extra = {} as Record<string, string>,
    tipOnFirstGlobe = false,
    tipOnEveryGlobe = false,
    clearShifts = false,
    clearLag = 0,
    globeLag = 0,
    keyLag = 0,
    tipLag = 0,
  } = {},
) {
  const pages: Record<string, string> = {...xml, ...extra}
  const state = {
    page: start,
    text: '',
    tip: false,
    taps: [] as string[],
    clears: 0,
  }
  const edges: Partial<Record<string, Record<string, string>>> = {
    'romaji-letters': {shift: 'romaji-uppercase', more: 'romaji-numbers'},
    'romaji-uppercase': {shift: 'romaji-letters', more: 'romaji-numbers'},
    'romaji-numbers': {shift: 'romaji-symbols', more: 'romaji-letters'},
    'romaji-symbols': {shift: 'romaji-numbers', more: 'romaji-letters'},
    'english-letters': {
      shift: 'english-uppercase',
      more: 'english-numbers',
    },
    'english-uppercase': {
      shift: 'english-letters',
      more: 'english-numbers',
    },
    'english-numbers': {shift: 'english-symbols', more: 'english-letters'},
    'english-symbols': {shift: 'english-numbers', more: 'english-letters'},
  }
  const typed: Record<string, string> = {
    空白: ' ',
    半角空白: ' ',
    space: ' ',
    アンパサンド: '&',
    ampersand: '&',
  }
  const center = (attributes: string) => {
    const number = (name: string) =>
      Number(new RegExp(` ${name}="([^"]*)"`).exec(attributes)![1])
    return [
      Math.floor(number('x') + number('width') / 2),
      Math.floor(number('y') + number('height') / 2),
    ]
  }
  const globe = center(
    /<XCUIElementTypeButton ([^>]*name="次のキーボード"[^>]*)>/.exec(
      pages[start]!,
    )![1]!,
  )
  const tip = center(TIP)
  let globeTaps = 0
  let pending: {page: string; reads: number} | undefined
  let tipReads = -1
  let clearReads = -1
  const clear = () => {
    state.text = ''
    // An emptied field can turn on auto-capitalization.
    if (clearShifts) {
      state.page = state.page.replace('letters', 'uppercase')
    }
  }
  // A lagging clear lands, text and Shift together, after `clearLag` reads of the source or the field.
  const clearRead = () => {
    if (clearReads >= 0 && clearReads-- === 0) {
      clear()
    }
  }
  const session: IosKeyboardSession = {
    source() {
      clearRead()
      if (tipReads >= 0 && tipReads-- === 0) {
        state.tip = false
      }
      if (pending && pending.reads-- === 0) {
        state.page = pending.page
        pending = undefined
      }
      return Promise.resolve(
        state.tip ? withTip(pages[state.page]!) : pages[state.page]!,
      )
    },
    tapAt(x, y) {
      if (state.tip) {
        if (x === tip[0] && y === tip[1]) {
          state.taps.push('続ける')
          if (tipLag) {
            tipReads = tipLag
          } else {
            state.tip = false
          }
        } else {
          state.taps.push('covered')
        }
        return Promise.resolve()
      }
      if (x === globe[0] && y === globe[1]) {
        state.taps.push('globe')
        if (tipOnEveryGlobe || (tipOnFirstGlobe && globeTaps++ === 0)) {
          state.tip = true
          return Promise.resolve()
        }
        // A tap before the last one landed moves on from the keyboard that one is switching to.
        const from = pending?.page ?? state.page
        const next = cycle[(cycle.indexOf(from) + 1) % cycle.length]!
        if (globeLag) {
          pending = {page: next, reads: globeLag}
        } else {
          state.page = next
        }
        return Promise.resolve()
      }
      const key = iosKeyboardGrid(pages[state.page]!).find(
        ({center}) => center[0] === x && center[1] === y,
      )
      if (!key) {
        throw new Error(`No key at ${x}, ${y} on ${state.page}`)
      }
      state.taps.push(key.id)
      const to = edges[state.page]?.[key.id]
      if (to && keyLag) {
        pending = {page: to, reads: keyLag}
      } else if (to) {
        state.page = to
      } else if (typed[key.id] ?? [...key.label].length === 1) {
        state.text += typed[key.id] ?? key.label
        if (state.page.endsWith('-uppercase')) {
          state.page = state.page.replace('uppercase', 'letters')
        }
      }
      return Promise.resolve()
    },
    fieldValue() {
      clearRead()
      return Promise.resolve(state.text)
    },
    clearField() {
      state.clears++
      if (clearLag) {
        clearReads = clearLag
      } else {
        clear()
      }
      return Promise.resolve()
    },
  }
  return {session, state}
}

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

  test('fails to read the keys behind the quick-switch tip', async () => {
    const {session, state} = simulator('romaji-letters')
    state.tip = true
    await expect(iosKeyboardWalk(session).read()).rejects.toThrow(/tip.*続ける/)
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
    expect(state.taps).toEqual(['続ける', 'more'])

    const upper = simulator('english-uppercase')
    await iosKeyboardWalk(upper.session).reset()
    expect(upper.state.page).toBe('english-letters')
    expect(upper.state.taps).toEqual(['shift'])

    const letters = simulator('kana-letters')
    letters.state.text = 'か'
    await iosKeyboardWalk(letters.session).reset()
    expect(letters.state.taps).toEqual([])
    expect(letters.state.clears).toBe(1)
  })

  test('reset waits for the tip to go before reading the keys', async () => {
    const {session, state} = simulator('english-numbers', {tipLag: 2})
    state.tip = true
    await iosKeyboardWalk(session).reset()
    expect(state.page).toBe('english-letters')
    expect(state.taps).toEqual(['続ける', 'more'])
  })

  test('reset waits for each switch to land before the next', async () => {
    const {session, state} = simulator('english-symbols', {keyLag: 2})
    await iosKeyboardWalk(session).reset()
    expect(state.page).toBe('english-letters')
    expect(state.taps).toEqual(['more'])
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
    }
    await iosKeyboardWalk(session).reset()
    expect(taps).toBe(1)
  })

  test('reset turns off the shift a clear turned on', async () => {
    const {session, state} = simulator('english-letters', {clearShifts: true})
    state.text = 'x'
    await iosKeyboardWalk(session).reset()
    expect([state.page, state.text]).toEqual(['english-letters', ''])
    expect(state.taps).toEqual(['shift'])
  })

  test('reset waits for a lagging clear and the shift it turns on', async () => {
    const {session, state} = simulator('english-letters', {
      clearShifts: true,
      clearLag: 2,
    })
    state.text = 'x'
    await iosKeyboardWalk(session).reset()
    expect([state.page, state.text]).toEqual(['english-letters', ''])
    expect(state.taps).toEqual(['shift'])
  })

  test('reset leaves an empty field alone', async () => {
    const {session, state} = simulator('english-letters', {
      clearShifts: true,
      clearLag: 5,
    })
    await iosKeyboardWalk(session).reset()
    for (let read = 0; read < 10; read++) {
      await session.source()
    }
    expect(state.clears).toBe(0)
    expect(state.page).toBe('english-letters')
  })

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
    }
    await selectIosLayout(session, 'kana', 3)
    expect(taps).toBe(1)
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
    }
    await expect(selectIosLayout(session, 'romaji', 3)).rejects.toThrow(
      'iOS has no next keyboard key to switch from english to romaji.',
    )
  })
})
