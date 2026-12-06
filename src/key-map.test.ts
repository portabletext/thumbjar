import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, test, vi} from 'vitest'
import {gridForMap, keyboardGrid} from './gboard/key-map.ts'
import {
  classifyKey,
  followKeyRoute,
  invalidateKeyMap,
  pageIdentity,
  routeToCharacter,
  verifyTyped,
  walkKeyboard,
  writeKeyMap,
  type KeyPage,
} from './key-map.ts'

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), 'utf8')
const grid = (xml: string) =>
  gridForMap(keyboardGrid(xml)).map(({id, label, slot}) => ({id, label, slot}))

test.each([
  ['=', 'Equals'],
  ['€', '€'],
])('routes to the probe key that types %s', async (character, label) => {
  const symbols = grid(fixture('probe-en-symbols'))
  const more = grid(fixture('probe-en-more-symbols'))
  const from = pageIdentity(symbols)
  const to = pageIdentity(more)
  const switchKey = symbols.find((key) => key.label === 'More symbols')!
  const symbol = more.find((key) => key.label === label)!
  const observe = vi.fn(() => Promise.resolve({page: to, text: character}))
  const typed = await classifyKey(to, observe)
  expect(observe).toHaveBeenCalledTimes(1)
  const pages: KeyPage[] = [
    {
      id: from,
      name: 'symbols',
      keys: [{...switchKey, effect: 'edge', to: [to]}],
    },
    {id: to, name: 'more symbols', keys: [{...symbol, ...typed}]},
  ]
  expect(routeToCharacter(pages, from, character)).toEqual([
    pages[0]!.keys[0],
    {...symbol, effect: 'types', typed: character},
  ])
})

test.each([
  ['！', '感嘆符'],
  ['「', '左かぎかっこ'],
])(
  'observes %s from a Japanese symbol grid with the same key ids',
  async (character, label) => {
    const general = fixture('ja-rich-symbols')
    // The probe retained the general grid only. Simulate another tab with a different label in the same slot.
    const other = general.replace('content-desc="@"', `content-desc="${label}"`)
    const before = grid(general)
    const after = grid(other)
    const from = pageIdentity(before)
    const to = pageIdentity(after)
    expect(before.map(({id}) => id)).toEqual(after.map(({id}) => id))
    expect(from).not.toBe(to)
    expect(pageIdentity([...after].reverse())).toBe(to)
    const tab = before.find((key) => key.id === 'tab' && key.label === '括弧')!
    const cell = after.find(
      (key) => key.id === 'symbol' && key.label === label,
    )!
    const edge = await classifyKey(from, () =>
      Promise.resolve({page: to, text: ''}),
    )
    const typed = await classifyKey(to, () =>
      Promise.resolve({page: to, text: character}),
    )
    expect(
      routeToCharacter(
        [
          {id: from, name: '一般', keys: [{...tab, ...edge}]},
          {id: to, name: '括弧', keys: [{...cell, ...typed}]},
        ],
        from,
        character,
      ),
    ).toEqual([
      {...tab, ...edge},
      {...cell, effect: 'types', typed: character},
    ])
  },
)

test('checks a silent tap twice, without repeating a tap that had an effect', async () => {
  const pad = pageIdentity(grid(fixture('probe-ja-numbers')))
  const tap = vi.fn(() => Promise.resolve({page: pad, text: ''}))
  expect(await classifyKey(pad, tap)).toEqual({effect: 'inert'})
  expect(tap).toHaveBeenCalledTimes(2)
  tap.mockResolvedValueOnce({page: 'other', text: 'ｑ'})
  expect(await classifyKey(pad, tap)).toEqual({effect: 'types', typed: 'ｑ'})
  expect(tap).toHaveBeenCalledTimes(3)
})

test('uses the actual page when a switch has more than one destination', async () => {
  const back = {
    id: 'back',
    label: 'Letters',
    slot: 0,
    effect: 'edge',
    to: ['letters', 'capitals'],
  } as const
  const shift = {
    id: 'shift',
    label: 'Shift enabled',
    slot: 0,
    effect: 'edge',
    to: ['letters'],
  } as const
  const key = {
    id: 'key',
    label: 'a',
    slot: 0,
    effect: 'types',
    typed: 'a',
  } as const
  const pages: KeyPage[] = [
    {id: 'symbols', name: 'symbols', keys: [{...back, to: [...back.to]}]},
    {id: 'capitals', name: 'capitals', keys: [{...shift, to: [...shift.to]}]},
    {id: 'letters', name: 'letters', keys: [key]},
  ]
  const tap = vi.fn((next: {id: string}) =>
    Promise.resolve(next.id === 'back' ? 'capitals' : 'letters'),
  )
  await followKeyRoute(
    'symbols',
    (page, tried) => routeToCharacter(pages, page, 'a', tried),
    tap,
  )
  expect(tap.mock.calls.map(([{id}]) => id)).toEqual(['back', 'shift', 'key'])
})

test('walks pages and clears typed input before the next tap', async () => {
  const edge = {id: 'switch', label: 'Switch', slot: 0}
  const symbol = {id: 'cell', label: 'Currency', slot: 0}
  let page = 0
  let text = ''
  const map = await walkKeyboard({
    read() {
      return Promise.resolve({
        keys: page ? [edge, symbol] : [edge],
        name: page ? 'symbols' : 'letters',
        text,
      })
    },
    tap(key) {
      expect(text).toBe('')
      if (key.id === edge.id) {
        page = 1 - page
      } else {
        text = '€'
      }
      return Promise.resolve()
    },
    clear() {
      text = ''
      return Promise.resolve()
    },
    reset() {
      page = 0
      return Promise.resolve()
    },
  })
  expect(
    routeToCharacter(map.pages, map.start!, '€').map(({id}) => id),
  ).toEqual(['switch', 'cell'])
  expect(page).toBe(0)
})

test('invalidates the cache when a key types a different character', () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-keys-'))
  const file = join(directory, 'keys.json')
  try {
    writeKeyMap(file, {pages: []})
    const invalidate = () => invalidateKeyMap(file)
    verifyTyped('=', '', invalidate)
    expect(existsSync(file)).toBe(true)
    expect(() => verifyTyped('=', '-', invalidate)).toThrow(
      'key map out of date',
    )
    expect(existsSync(file)).toBe(false)
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})
