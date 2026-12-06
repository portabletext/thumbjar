import {readFileSync} from 'node:fs'
import {expect, test, vi} from 'vitest'
import {cdpEval} from '../device/cdp.ts'
import type {Device} from '../device/u2.ts'
import {fixtureKeyMap} from '../fixtures/suites/key-map-fixture.ts'
import {walkKeyboard} from '../key-map.ts'
import {
  androidKeyboardWalk,
  keyboardGrid,
  prepareMappedText,
} from './key-map.ts'

vi.mock(import('../device/adb.ts'), () => ({
  adb: () => Promise.reject(new Error('Discovery must stay in Gboard')),
}))
vi.mock(import('../device/cdp.ts'), () => ({cdpEval: vi.fn()}))
vi.mock(import('../device/util.ts'), async (original) => ({
  ...(await original()),
  sleep: () => Promise.resolve(),
}))

function fixture(name: string) {
  return readFileSync(
    new URL(`../fixtures/${name}.xml`, import.meta.url),
    'utf8',
  )
}

function discovery(initial: string, field = 'window.__field()') {
  const state = {xml: initial, text: '', blurred: false, onDump: () => {}}
  vi.mocked(cdpEval).mockImplementation((expression) => {
    if (expression === `${field}.value`) {
      return Promise.resolve(state.text)
    }
    if (expression.includes("execCommand('delete')")) {
      state.text = ''
      return Promise.resolve()
    }
    if (expression.includes('.blur()')) {
      state.blurred = true
      return Promise.resolve()
    }
    if (expression.includes('.focus(')) {
      return Promise.resolve()
    }
    if (expression.includes('getBoundingClientRect()')) {
      return Promise.resolve({
        x: 206.55059814453125,
        y: 221.33334350585938,
        devicePixelRatio: 2.625,
        innerHeight: 786,
        screenHeight: 915,
      })
    }
    throw new Error(`Unexpected discovery expression: ${expression}`)
  })
  const click = vi.fn<(x: number, y: number) => Promise<void>>()
  const swipe = vi.fn<() => Promise<void>>()
  const device = {
    dumpHierarchy: () => {
      state.onDump()
      return Promise.resolve(state.xml)
    },
    click,
    swipe,
  } as unknown as Device
  const backend = androidKeyboardWalk(device)
  return {backend, click, device, state, swipe}
}

test('English discovery can restart on its initial shifted page after clearing a one-shot capital', async () => {
  // CI 2 and CI 3 have the same initial Gboard grid. The dump contains the
  // shifted page only, so derive the unshifted labels at the same positions.
  const upper = fixture('en-keyboard')
  const lower = upper
    .replaceAll(
      /content-desc="([A-Z])"/g,
      (_, letter: string) => `content-desc="${letter.toLowerCase()}"`,
    )
    .replace('content-desc="Shift enabled"', 'content-desc="Shift"')
  const {backend, click, state} = discovery(upper)
  click.mockImplementation((x, y) => {
    if (state.blurred) {
      expect([x, y]).toEqual([542, 919])
      state.blurred = false
      state.xml = upper
      return Promise.resolve()
    }
    const key = keyboardGrid(state.xml).find(
      ({center}) => center[0] === x && center[1] === y,
    )
    expect(['Q', 'W']).toContain(key?.label)
    state.text = key?.label ?? ''
    state.xml = lower
    return Promise.resolve()
  })
  // Exercise the remaining-work branch with no classified path back to the
  // initial page. CI 3 did not capture the walk's pending work or routes.
  const map = await walkKeyboard(backend, {
    defer: ({label}) => label !== 'Q' && label !== 'W',
  })
  expect(
    map.pages
      .flatMap(({keys}) => keys)
      .filter((key) => key.effect === 'types')
      .map(({typed}) => typed),
  ).toEqual(['Q', 'W'])
  expect(state.xml).toBe(upper)
  expect(state.text).toBe('')
})

test('Japanese discovery reads a one-shot K delivered during the hierarchy dump before routing via Shift', async () => {
  const lower = fixture('ja-keyboard')
  // CI 3 captures the lowercase layout at startup and reports K during route
  // following. Model delivery during the dump that sees one-shot Shift end.
  const upper = lower
    .replaceAll(
      /content-desc="([a-z])"/g,
      (_, letter: string) => `content-desc="${letter.toUpperCase()}"`,
    )
    .replace('content-desc="Shift"', 'content-desc="Shift enabled"')
  const {backend, click, state} = discovery(lower)
  click.mockImplementation((x, y) => {
    const key = keyboardGrid(state.xml).find(
      ({center}) => center[0] === x && center[1] === y,
    )
    if (key?.id === 'key_pos_shift') {
      state.xml = state.xml === lower ? upper : lower
    } else if (key?.label === 'K' || key?.label === 'L') {
      const typed = key.label
      state.onDump = () => {
        state.text = typed
        state.xml = lower
        state.onDump = () => {}
      }
    } else {
      throw new Error(`Unexpected tap: ${key?.label}`)
    }
    return Promise.resolve()
  })
  const map = await walkKeyboard(backend, {
    defer: ({id, label}) =>
      id !== 'key_pos_shift' && label !== 'K' && label !== 'L',
  })
  const keys = map.pages.flatMap((page) => page.keys)
  expect(
    keys.filter((key) => key.effect === 'types').map(({typed}) => typed),
  ).toEqual(['K', 'L'])
  expect(
    keys.filter(({id}) => id === 'key_pos_shift').map(({effect}) => effect),
  ).toEqual(['edge', 'edge'])
  expect(state.xml).toBe(lower)
  expect(state.text).toBe('')
})

test('Japanese symbol search probes the clipped wanted cells before unrelated general symbols', async () => {
  // CI 4 ended back on the number pad after recording a swipe for ° at +94.6s.
  // The earlier rich panel capture supplies the clipped general grid.
  const pad = fixture('ci4-ja-search-pad')
  const general = fixture('ja-rich-symbols')
  const scrolled = general.replaceAll(
    /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g,
    (bounds, left: string, top: string, right: string, bottom: string) => {
      if (Number(top) < 2016 || Number(bottom) > 2136) {
        return bounds
      }
      const movedBottom = Number(bottom) === 2136 ? 2134 : Number(bottom) - 118
      return `bounds="[${left},${Number(top) - 118}][${right},${movedBottom}]"`
    },
  )
  const {backend, click, swipe, state} = discovery(pad)
  let probes = 0
  click.mockImplementation((x, y) => {
    const key = keyboardGrid(state.xml).find(
      ({center}) => center[0] === x && center[1] === y,
    )
    if (key?.label === '記号キーボード') {
      state.xml = general
    } else if (key?.label === '文字キーボード') {
      state.xml = pad
    } else {
      if (++probes > 2) {
        throw new Error('Search budget exhausted before the clipped row')
      }
      state.text = key?.label === '節記号' ? '§' : (key?.label ?? '')
    }
    return Promise.resolve()
  })
  swipe.mockImplementation(() => {
    state.xml = scrolled
    return Promise.resolve()
  })
  const result = await walkKeyboard(backend, {
    wanted: ['°', '§'],
    defer: ({label}) =>
      ![
        '記号キーボード',
        '文字キーボード',
        '@',
        '#',
        '*',
        '°',
        '節記号',
      ].includes(label),
  })
  expect(
    result.pages
      .flatMap(({keys}) => keys)
      .filter((key) => key.effect === 'types')
      .map(({typed}) => typed),
  ).toEqual(['°', '§'])
  expect(swipe).toHaveBeenCalledTimes(1)
  expect(result.panelComplete).toBe(false)
})

test('Japanese editor scratch reset reopens the IME after Chrome hides it on blur', async () => {
  // CI 4 showed the keyboard before search and lost it in the read after
  // reset. Logcat shows null input, editable input, then the pending hide.
  const visible = fixture('ja-keyboard')
  const hidden = fixture('ci4-ja-search-hidden')
  const field = 'frame.contentDocument.querySelector("textarea")'
  const {click, state, device} = discovery(visible, field)
  const backend = androidKeyboardWalk(device, field, 'frame.contentDocument')
  state.onDump = () => {
    if (state.blurred) {
      state.xml = hidden
    }
  }
  click.mockImplementation(() => {
    expect(state.blurred).toBe(true)
    state.blurred = false
    state.xml = visible
    return Promise.resolve()
  })
  expect((await backend.read()).keys.length).toBeGreaterThan(0)
  await backend.reset()
  expect((await backend.read()).keys.length).toBeGreaterThan(0)
  expect(click).toHaveBeenCalledTimes(1)
})

test('a character on no discovered page is named as missing from every page thumbjar can see', async () => {
  const {device} = discovery(fixture('en-keyboard'))
  await expect(
    prepareMappedText(
      device,
      structuredClone(fixtureKeyMap),
      ['a！'],
      '/nonexistent',
    ),
  ).rejects.toThrow('Gboard has no key for "！" on any page thumbjar can see.')
})
