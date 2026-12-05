import {readFileSync} from 'node:fs'
import {expect, test, vi} from 'vitest'
import type {Device} from '../device/u2.ts'
import {packageNodes} from './hierarchy.ts'
import {
  cutOffKeys,
  keyCharacter,
  LAYOUTS,
  NAMED_KEYS,
  panelTabs,
  POPUPS,
  shownLayout,
  typeSymbols,
} from './symbols.ts'

vi.mock(import('../device/util.ts'), async (original) => ({
  ...(await original()),
  sleep: async () => {},
}))

const nodes = (fixture: string) =>
  packageNodes(
    readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    'com.google.android.inputmethod.latin',
  )

/** The recorded dump of each layout that types. */
const TYPING_DUMPS = {
  en: {symbols: 'en-symbols.xml'},
  ja: {pad: 'ja-numbers.xml', richSymbols: 'ja-rich-symbols.xml'},
} as const

test('recorded held keys supply every popup character in the popup table', () => {
  const labels: Record<string, string> = {
    'underline': '_',
    'Middle dot': '·',
    '中点': '・',
    '下線': '_',
  }
  for (const [keyboard, fixture, label, popupY] of [
    ['en', 'en-symbols-dash-held.xml', 'Dash', 1701],
    ['ja', 'ja-rich-symbols-dash-held.xml', 'ダッシュ', 1555],
  ] as const) {
    expect(
      nodes(fixture)
        .filter((node) => node.center[1] === popupY)
        .map((node) => labels[node.label] ?? node.label),
    ).toEqual(POPUPS[keyboard]['-']!.popup)
    expect(POPUPS[keyboard]['-']!.label).toEqual(label)
  }
})

test('every named key is on a recorded dump of a layout that types', () => {
  for (const keyboard of ['en', 'ja'] as const) {
    const labels = Object.values(TYPING_DUMPS[keyboard]).flatMap((fixture) =>
      nodes(fixture).map((node) => node.label),
    )
    expect(
      Object.keys(NAMED_KEYS[keyboard]).filter(
        (label) => !labels.includes(label),
      ),
    ).toEqual([])
  }
})

test('a key types the one non-letter character it is labelled with, or the character its name says', () => {
  const typed = (keyboard: 'en' | 'ja', fixture: string) =>
    [
      ...new Set(
        nodes(fixture).flatMap(
          (node) => keyCharacter(keyboard, node.label) ?? [],
        ),
      ),
    ].join('')

  expect({
    en: typed('en', 'en-symbols.xml'),
    pad: typed('ja', 'ja-numbers.xml'),
    panel: typed('ja', 'ja-rich-symbols.xml'),
    // Letters, as the pad's cursor keys 左 and 右, and names that do not say which character they type.
    untyped: [
      ['ja', '左'],
      ['ja', '右'],
      ['ja', '円記号'],
      ['ja', '華氏'],
      ['ja', '数記号'],
      ['en', 'More symbols'],
    ].map(([keyboard, label]) => keyCharacter(keyboard as 'en' | 'ja', label!)),
  }).toEqual({
    en: '1234567890@#$_&-+()/*"\':;!?, .',
    pad: '123456789(0. ',
    panel: '1234567890!@#$%^&*()\'"=_`:;?~|+-\\/[]{}<>“”・‘’¡¿€£¢©®™℃°§†‡‥…‰',
    untyped: [undefined, undefined, undefined, undefined, undefined, undefined],
  })
})

test('no two keys of a recorded layout type the same character', () => {
  for (const keyboard of ['en', 'ja'] as const) {
    for (const fixture of Object.values(TYPING_DUMPS[keyboard])) {
      // The numeric pad's digit keys hold a text node of their own digit, which is the same key.
      const labels = [...new Set(nodes(fixture).map((node) => node.label))]
      const typed = labels.flatMap(
        (label) => keyCharacter(keyboard, label) ?? [],
      )
      expect([
        fixture,
        typed.filter((character, index) => typed.indexOf(character) !== index),
      ]).toEqual([fixture, []])
    }
  }
})

test("the keys a scrollable container cuts off are the ones shorter than its tallest key, at the container's edge", () => {
  const read = (fixture: string) =>
    cutOffKeys(
      readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    ).map(({label, edge}) => `${label} ${edge}`)

  expect({
    en: read('en-symbols.xml'),
    pad: read('ja-numbers.xml'),
    panel: read('ja-rich-symbols.xml'),
  }).toEqual({
    en: [],
    pad: [],
    panel: [
      '° bottom',
      '節記号 bottom',
      '数記号 bottom',
      'ダガー bottom',
      'ダブルダガー bottom',
      '2 点リーダー bottom',
      '省略記号 bottom',
      'パーミル記号 bottom',
    ],
  })
})

test('each recorded layout dump shows its own layout and no other', () => {
  for (const [keyboard, fixture, layout] of [
    ['en', 'en-keyboard.xml', 'letters'],
    ['en', 'en-symbols.xml', 'symbols'],
    ['ja', 'ja-keyboard.xml', 'letters'],
    ['ja', 'ja-alphabet.xml', 'alphabet'],
    ['ja', 'ja-numbers.xml', 'pad'],
    ['ja', 'ja-rich-symbols.xml', 'richSymbols'],
    ['ja', 'ja-rich-symbols-history.xml', 'richSymbols'],
  ] as const) {
    expect([fixture, shownLayout(LAYOUTS[keyboard], nodes(fixture))]).toEqual([
      fixture,
      layout,
    ])
  }
})

test('each layout is read off the resource ids of its keys, whatever language labels them', () => {
  const russian: Record<string, string> = {
    key_pos_switch_to_symbol: 'Клавиатура символов',
    key_pos_back_to_prime: 'Буквенная клавиатура',
    key_pos_switch_hiragana_alphabet: 'Цифровая клавиатура',
  }
  const relabelled = (fixture: string) =>
    nodes(fixture).map((node) => ({
      ...node,
      label: russian[node.id] ?? node.label,
    }))

  expect(
    (
      [
        ['en', 'en-keyboard.xml'],
        ['en', 'en-symbols.xml'],
        ['ja', 'ja-keyboard.xml'],
        ['ja', 'ja-alphabet.xml'],
        ['ja', 'ja-numbers.xml'],
        ['ja', 'ja-rich-symbols.xml'],
      ] as const
    ).map(([keyboard, fixture]) =>
      shownLayout(LAYOUTS[keyboard], relabelled(fixture)),
    ),
  ).toEqual(['letters', 'symbols', 'letters', 'alphabet', 'pad', 'richSymbols'])
})

test("the 記号キーボード panel's tabs are read off its tab strip, the one the grid shows marked selected, and no other layout has tabs", () => {
  const read = (fixture: string) =>
    panelTabs(
      readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    ).map(({label, selected}) => (selected ? `[${label}]` : label))
  const tabs = ['履歴', '一般', '括弧', '矢印', '数学', '数字', '図形']

  expect({
    general: read('ja-rich-symbols.xml'),
    history: read('ja-rich-symbols-history.xml'),
    historyKeys: nodes('ja-rich-symbols-history.xml')
      .filter((node) => node.center[1] > 1308 && node.center[1] < 2136)
      .map((node) => node.label),
    others: [
      'en-keyboard.xml',
      'en-symbols.xml',
      'ja-keyboard.xml',
      'ja-alphabet.xml',
      'ja-numbers.xml',
    ].flatMap(read),
  }).toEqual({
    general: tabs.map((tab) => (tab === '一般' ? '[一般]' : tab)),
    history: tabs.map((tab) => (tab === '履歴' ? '[履歴]' : tab)),
    historyKeys: ['@', '*', '#'],
    others: [],
  })
})

/**
 * A fake English Gboard with a letters page and a first symbols page, whose Space sends it back to the letters
 * when `returns` says so, and whose first dump after that Space still shows the page from before it.
 */
function spaceKeyboard(returns: boolean) {
  let layout = 'letters'
  let stale: string | undefined
  const taps: string[] = []
  const xml = (page: string) =>
    `<hierarchy><node package="com.google.android.inputmethod.latin" resource-id="com.google.android.inputmethod.latin:id/${page === 'letters' ? 'key_pos_switch_to_symbol' : 'key_pos_back_to_prime'}" content-desc="${page === 'letters' ? 'Symbol keyboard' : 'Letter keyboard'}" bounds="[0,0][100,100]"/><node package="com.google.android.inputmethod.latin" resource-id="com.google.android.inputmethod.latin:id/key_pos_space" content-desc="Space" bounds="[100,0][200,100]"/></hierarchy>`
  const device = {
    dumpHierarchy: () => {
      const page = stale ?? layout
      stale = undefined
      return Promise.resolve(xml(page))
    },
    click: (x: number) => {
      if (x === 50) {
        taps.push(layout === 'letters' ? 'Symbol keyboard' : 'Letter keyboard')
        layout = layout === 'letters' ? 'symbols' : 'letters'
      } else {
        taps.push('Space')
        stale = layout
        if (returns) {
          layout = 'letters'
        }
      }
      return Promise.resolve()
    },
  } as unknown as Device
  return {device, taps, layout: () => layout}
}

test.each([
  {returns: true, taps: ['Symbol keyboard', 'Space']},
  {returns: false, taps: ['Symbol keyboard', 'Space', 'Letter keyboard']},
])(
  'a Space typed first on the symbols ends on the letters, read past a stale dump, when Gboard returns: $returns',
  async ({returns, taps}) => {
    const keyboard = spaceKeyboard(returns)
    await typeSymbols(keyboard.device, 'en', ' ', (_label, center) =>
      keyboard.device.click(...center),
    )
    expect({taps: keyboard.taps, layout: keyboard.layout()}).toEqual({
      taps,
      layout: 'letters',
    })
  },
  30_000,
)
