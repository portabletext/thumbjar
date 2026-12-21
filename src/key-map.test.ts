import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {expect, test, vi} from 'vitest'
import type {Device} from './device/u2.ts'
import {fixtureKeyMap} from './fixtures/suites/key-map-fixture.ts'
import {evalOnField} from './gboard/field.ts'
import {gridForMap, keyboardGrid, typeMappedText} from './gboard/key-map.ts'
import {
  classifyKey,
  followKeyRoute,
  invalidateKeyMap,
  KeyWalkStrandedError,
  pageIdentity,
  READ_TAP_INPUT,
  receivedKeySince,
  routeToCharacter,
  typedSince,
  verifyTyped,
  walkKeyboard,
  writeKeyMap,
  type Key,
  type KeyPage,
  type TapInput,
} from './key-map.ts'

test('reads keydowns separately from the input used to verify a tap', () => {
  const {window} = new JSDOM('', {runScripts: 'outside-only'})
  const events: object[] = []
  Object.assign(window, {__thumbjar: {state: () => ({text: '', events})}})
  const read = () => window.eval(READ_TAP_INPUT) as TapInput
  const key = {key: 'a', keyCode: 229, isComposing: true}
  events.push({type: 'keydown', ...key})
  const before = read()
  expect(before.keydowns).toEqual([key])
  events.push({type: 'keyup', ...key}, {type: 'keydown', ...key, key: 'b'})
  expect(receivedKeySince(before, read(), 'a')).toBe(false)
  expect(receivedKeySince(before, read(), 'b')).toBe(true)
  expect(typedSince(before, read())).toBe('')
  events.push({type: 'beforeinput', inputType: 'insertText', data: 'c'})
  expect(typedSince(before, read())).toBe('c')
  window.close()
})

test.each([
  ['a', 'a', 65, true],
  ['a', 'A', 65, false],
  [' ', '\u00a0', 32, true],
  ['\u00a0', ' ', 32, true],
  [' ', '\u3000', 32, false],
  ['\u3000', '\u3000', 32, true],
  ['a', 'Process', 229, false],
  ['a', 'Unidentified', 229, false],
  ['a', null, 229, false],
  ['a', 'a', 229, true],
] as const)(
  'matches %j against keydown %j (%i)',
  (expected, key, keyCode, matches) => {
    const before = {text: '', events: [], keydowns: []}
    const after = {...before, keydowns: [{key, keyCode, isComposing: true}]}
    expect(receivedKeySince(before, after, expected)).toBe(matches)
  },
)

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), 'utf8')
const grid = (xml: string) =>
  gridForMap(keyboardGrid(xml)).map(({center: _center, ...key}) => key)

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
    const other = general
      .replace('content-desc="@"', `content-desc="${label}"`)
      .replace(/content-desc="(一般|括弧)"[^>]+>/g, (tag, tab: string) =>
        tag.replace(/selected="[^"]*"/, `selected="${tab === '括弧'}"`),
      )
    const before = grid(general)
    const after = grid(other)
    const from = pageIdentity(before)
    const to = pageIdentity(after)
    expect(before.map(({id}) => id).sort()).toEqual(
      after.map(({id}) => id).sort(),
    )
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
    routeToCharacter(map.pages, pageIdentity([edge]), '€').map(({id}) => id),
  ).toEqual(['switch', 'cell'])
  expect(page).toBe(0)
})

test('waits for a delayed layout transition before trying the switch again', async () => {
  const edge = {id: 'switch', label: 'Switch', slot: 0}
  const symbol = {id: 'cell', label: 'Currency', slot: 0}
  let page = false
  let delay = 0
  let text = ''
  const map = await walkKeyboard({
    read() {
      if (delay && --delay === 0) {
        page = !page
      }
      return Promise.resolve({
        keys: page ? [edge, symbol] : [edge],
        name: 'page',
        text,
      })
    },
    tap(key) {
      if (key.id === edge.id) {
        delay = 2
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
      page = false
      return Promise.resolve()
    },
  })
  expect(map.pages.flatMap(({keys}) => keys)).toContainEqual({
    ...symbol,
    effect: 'types',
    typed: '€',
  })
})

test('invalidates the cache when a key types a different character', () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-keys-'))
  const file = join(directory, 'test.thumbjar-keys-v1-test-en-qwerty.json')
  try {
    const unrelated = join(directory, 'keys.json')
    writeKeyMap(unrelated, {keyboard: 'en-US', layout: 'qwerty', pages: []})
    invalidateKeyMap(unrelated, directory)
    expect(existsSync(unrelated)).toBe(true)
    writeKeyMap(file, {keyboard: 'en-US', layout: 'qwerty', pages: []})
    invalidateKeyMap(file, join(directory, 'different-avd-home'))
    const invalidate = () => invalidateKeyMap(file, directory)
    expect(existsSync(file)).toBe(true)
    expect(() => verifyTyped('=', '-', invalidate)).toThrow(
      'Key map out of date',
    )
    expect(existsSync(file)).toBe(false)
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('invalidates a cache whose name carries a later map version', () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-keys-'))
  const file = join(directory, 'iOS-18-3.thumbjar-keys-v2-ja-JP-romaji.json')
  try {
    writeKeyMap(file, {keyboard: 'ja-JP', layout: 'romaji', pages: []})
    invalidateKeyMap(file, directory)
    expect(existsSync(file)).toBe(false)
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('fails when a walk cannot return to its start page', async () => {
  const open = {id: 'open', label: 'Symbols', slot: 0}
  let onSymbols = false
  await expect(
    walkKeyboard({
      read() {
        return Promise.resolve({
          keys: onSymbols ? [] : [open],
          name: 'page',
          text: '',
        })
      },
      tap() {
        onSymbols = true
        return Promise.resolve()
      },
      clear: () => Promise.resolve(),
      reset: () => Promise.resolve(),
    }),
  ).rejects.toThrow('could not return to its start page')
})

test('reports the stranded page and its pending keys when discovery cannot return', async () => {
  const shift = {id: 'shift', label: 'Shift', slot: 0}
  const shiftOn = {id: 'shift', label: 'Shift enabled', slot: 0}
  const upperA = {id: 'a', label: 'A', slot: 1}
  const a = {id: 'a', label: 'a', slot: 1}
  const b = {id: 'b', label: 'b', slot: 2}
  const c = {id: 'c', label: 'c', slot: 3}
  const grids = {
    upper: [shift, upperA],
    lower: [shift, a, b, c],
    transient: [shiftOn, a, b, c],
  }
  let page: keyof typeof grids = 'upper'
  let text = ''
  let injected = false
  const backend = {
    read: () => Promise.resolve({keys: grids[page], name: page, text}),
    tap(key: Key) {
      if (key.id === 'shift') {
        page = page === 'upper' ? 'lower' : 'upper'
      } else {
        text = page === 'upper' ? 'A' : key.label
      }
      return Promise.resolve()
    },
    clear() {
      text = ''
      if (!injected && page === 'lower') {
        injected = true
        page = 'transient'
      } else if (page === 'transient') {
        page = 'lower'
      }
      return Promise.resolve()
    },
    reset() {
      page = 'upper'
      text = ''
      return Promise.resolve()
    },
  }
  let thrown: unknown
  try {
    await walkKeyboard(backend)
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(KeyWalkStrandedError)
  const {detail} = thrown as KeyWalkStrandedError
  const strandedId = pageIdentity(grids.transient)
  const stranded = detail.pages.find(({id}) => id === strandedId)
  expect(stranded).toEqual({
    id: strandedId,
    name: 'transient',
    observedKeys: 1,
    pendingKeys: ['a', 'b', 'c'],
    scrollable: false,
    exhausted: false,
  })
  expect(detail.goAttempts.some(({target}) => target === strandedId)).toBe(true)
  expect(detail.pages.find(({name}) => name === 'lower')?.pendingKeys).toEqual(
    [],
  )
})

test('discards a transient hybrid page seen briefly after a Shift tap', async () => {
  const shift = {id: 'shift', label: 'Shift', slot: 0}
  const shiftOn = {id: 'shift', label: 'Shift enabled', slot: 0}
  const lowerA = {id: 'a', label: 'a', slot: 1}
  const lowerB = {id: 'b', label: 'b', slot: 2}
  const upperA = {id: 'a', label: 'A', slot: 1}
  const upperB = {id: 'b', label: 'B', slot: 2}
  const grids = {
    letters: [shift, lowerA, lowerB],
    uppers: [shiftOn, upperA, upperB],
    // Lowercase letters labelled with the Shift-enabled indicator: a tree read
    // in the middle of a Shift transition. The real device returned it once
    // before settling (see /workspace/reviews/thumbjar/classify-keys/ci-483b780/key-discovery-failure.json).
    hybrid: [shiftOn, lowerA, lowerB],
  }
  let device: keyof typeof grids = 'letters'
  let text = ''
  let hybridUsed = false
  let hybridDue = false
  const backend = {
    read() {
      if (hybridDue && !hybridUsed) {
        hybridDue = false
        hybridUsed = true
        return Promise.resolve({keys: grids.hybrid, name: 'hybrid', text})
      }
      hybridDue = false
      return Promise.resolve({keys: grids[device], name: device, text})
    },
    tap(key: Key) {
      if (key.id === 'shift') {
        device = device === 'letters' ? 'uppers' : 'letters'
        hybridDue = true
      } else {
        const visible = grids[device].find(({id}) => id === key.id)
        text = visible?.label ?? ''
      }
      return Promise.resolve()
    },
    clear() {
      text = ''
      return Promise.resolve()
    },
    reset() {
      device = 'letters'
      text = ''
      return Promise.resolve()
    },
  }
  const map = await walkKeyboard(backend)
  expect(map.pages.map(({name}) => name).sort()).toEqual(['letters', 'uppers'])
})

test('throws a clear error when consecutive reads never agree on a page', async () => {
  const flipping = [
    [{id: 'a', label: 'a', slot: 0}],
    [{id: 'b', label: 'b', slot: 0}],
  ]
  let i = 0
  const backend = {
    read() {
      return Promise.resolve({
        keys: flipping[i++ % flipping.length]!,
        name: 'flipping',
        text: '',
      })
    },
    tap: () => Promise.resolve(),
    clear: () => Promise.resolve(),
    reset: () => Promise.resolve(),
  }
  await expect(walkKeyboard(backend)).rejects.toThrow(/could not settle/)
})

test('resumes deferred discovery and scans beyond the first grid view before declaring a miss', async () => {
  const open = {id: 'open', label: 'Symbols', slot: 0}
  const back = {id: 'back', label: 'Letters', slot: 0}
  const first = {id: 'symbol', label: 'First', slot: 0, kind: 'cell' as const}
  const second = {...first, label: 'Second'}
  let view = 0
  let text = ''
  const backend = {
    read() {
      return Promise.resolve({
        keys: view ? [back, view === 1 ? first : second] : [open],
        name: view ? 'symbols' : 'letters',
        scrollable: view > 0,
        text,
      })
    },
    tap(key: {label: string}) {
      switch (key.label) {
        case 'Symbols':
          view = 1
          break
        case 'Letters':
          view = 0
          break
        default:
          text = key.label === 'First' ? '°' : '§'
      }
      return Promise.resolve()
    },
    clear() {
      text = ''
      return Promise.resolve()
    },
    reset() {
      view = 0
      return Promise.resolve()
    },
    advance() {
      if (view !== 1) {
        return Promise.resolve(false)
      }
      view = 2
      return Promise.resolve(true)
    },
  }
  const prepared = await walkKeyboard(backend, {
    defer: (key) => key.id === open.id,
  })
  expect(prepared.pages.map(({name}) => name)).toEqual(['letters'])
  const partial = await walkKeyboard(backend, {
    known: prepared.pages,
    wanted: ['°'],
  })
  expect(partial.panelComplete).toBe(false)
  expect(view).toBe(0)
  const complete = await walkKeyboard(backend, {
    known: partial.pages,
    wanted: ['§', '€'],
  })
  expect(complete.panelComplete).toBe(true)
  expect(
    routeToCharacter(complete.pages, pageIdentity([open]), '§').at(-1),
  ).toEqual({...second, effect: 'types', typed: '§'})
  expect(view).toBe(0)
})

vi.mock(import('./gboard/field.ts'), async (original) => ({
  ...(await original()),
  evalOnField: vi.fn(),
}))

test('a Cyrillic Shift race preserves the key map', async () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-shift-'))
  const map = structuredClone(fixtureKeyMap)
  map.keyboard = 'ru-RU'
  for (const page of map.pages.slice(0, 2)) {
    const key = page.keys.find(({label}) => label === 'q' || label === 'Q')!
    if (key.effect !== 'types') {
      throw new Error('expected a typing key')
    }
    key.label = key.typed = key.label === 'Q' ? 'Й' : 'й'
    page.id = pageIdentity(page.keys)
  }
  const xml = fixture('en-keyboard').replace(
    'content-desc="Q"',
    'content-desc="Й"',
  )
  const device = {dumpHierarchy: () => Promise.resolve(xml)} as Device
  let text = ''
  vi.mocked(evalOnField).mockImplementation(() =>
    Promise.resolve({text, events: [], keydowns: []}),
  )
  try {
    await expect(
      typeMappedText(
        device,
        map,
        'Й',
        () => {
          text = 'й'
          return Promise.resolve()
        },
        out,
      ),
    ).rejects.toThrow('Gboard changed Shift while typing "Й".')
    expect(map.pages).toHaveLength(3)
  } finally {
    rmSync(out, {recursive: true, force: true})
  }
})
