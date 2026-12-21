import {mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, test, vi} from 'vitest'
import {cdpEval} from '../device/cdp.ts'
import type {Device} from '../device/u2.ts'
import {runAbortable} from '../device/util.ts'
import {fixtureKeyMap} from '../fixtures/suites/key-map-fixture.ts'
import {
  KeylessCharacterError,
  StaleKeyMapError,
  walkKeyboard,
} from '../key-map.ts'
import {FIELD_RECT, fieldRect} from './field.ts'
import {
  androidKeyboardWalk,
  keyboardGrid,
  prepareMappedText,
  typeMappedText,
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

function discovery(initial: string, field = 'window.__thumbjar.field()') {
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
    // The rect of the field the walk types into, and no other.
    if (
      expression ===
      (field === 'window.__thumbjar.field()' ? FIELD_RECT : fieldRect(field))
    ) {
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

// Gboard labels many symbol cells by name, not glyph. CI's 一般 grid typed `)` from 右かっこ only after
// probing the sixteen cells before it, which ran the symbol search past its deadline.
test('Japanese symbol search probes the cell named for a wanted symbol first', async () => {
  const pad = fixture('ci4-ja-search-pad')
  const general = fixture('ja-rich-symbols')
  const {backend, click, swipe, state} = discovery(pad)
  const probes: string[] = []
  click.mockImplementation((x, y) => {
    const key = keyboardGrid(state.xml).find(
      ({center}) => center[0] === x && center[1] === y,
    )
    if (key?.label === '記号キーボード') {
      state.xml = general
    } else if (key?.label === '文字キーボード') {
      state.xml = pad
    } else {
      probes.push(key?.label ?? '')
      state.text = key?.label === '右かっこ' ? ')' : (key?.label ?? '')
    }
    return Promise.resolve()
  })
  const result = await walkKeyboard(backend, {
    wanted: [')'],
    defer: (key) =>
      key.kind !== 'cell' &&
      !['記号キーボード', '文字キーボード'].includes(key.label),
  })
  expect(
    result.pages
      .flatMap(({keys}) => keys)
      .filter((key) => key.effect === 'types')
      .map(({label, typed}) => [label, typed]),
  ).toEqual([['右かっこ', ')']])
  expect(probes).toEqual(['右かっこ'])
  expect(swipe).not.toHaveBeenCalled()
})

test('Japanese symbol search goes on probing when the cell named for a wanted symbol types another', async () => {
  const pad = fixture('ci4-ja-search-pad')
  const general = fixture('ja-rich-symbols')
  const {backend, click, state} = discovery(pad)
  const probes: string[] = []
  const typed: Record<string, string> = {右かっこ: '(', 左かっこ: ')'}
  click.mockImplementation((x, y) => {
    const key = keyboardGrid(state.xml).find(
      ({center}) => center[0] === x && center[1] === y,
    )
    if (key?.label === '記号キーボード') {
      state.xml = general
    } else if (key?.label === '文字キーボード') {
      state.xml = pad
    } else {
      probes.push(key?.label ?? '')
      state.text = typed[key?.label ?? ''] ?? key?.label ?? ''
    }
    return Promise.resolve()
  })
  const result = await walkKeyboard(backend, {
    wanted: [')'],
    defer: (key) =>
      key.kind !== 'cell' &&
      !['記号キーボード', '文字キーボード'].includes(key.label),
  })
  expect(
    result.pages
      .flatMap(({keys}) => keys)
      .flatMap((key) =>
        key.effect === 'types' && ['右かっこ', '左かっこ'].includes(key.label)
          ? [[key.label, key.typed]]
          : [],
      ),
  ).toEqual([
    ['右かっこ', '('],
    ['左かっこ', ')'],
  ])
  expect(probes[0]).toBe('右かっこ')
  expect(probes.at(-1)).toBe('左かっこ')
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

test('a character on no discovered page is named, with the pages searched for it', async () => {
  const {device} = discovery(fixture('en-keyboard'))
  const error = await prepareMappedText(
    device,
    structuredClone(fixtureKeyMap),
    ['a！'],
    '/nonexistent',
  ).catch((thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(KeylessCharacterError)
  expect((error as KeylessCharacterError).message).toEqual(
    "'！' has no key on any page thumbjar can see. Pages searched: letters, capitals, symbols",
  )
})

test('a tap that produces no input fails once and leaves the cached map alone', async () => {
  // Build the lowercase letters page fixtureKeyMap's first page was derived
  // from. A lost tap is not evidence that the map is stale.
  const upper = fixture('en-keyboard')
  const xml = upper
    .replaceAll(
      /content-desc="([A-Z])"/g,
      (_, letter: string) => `content-desc="${letter.toLowerCase()}"`,
    )
    .replace('content-desc="Shift enabled"', 'content-desc="Shift"')
  const state = {text: '', events: [] as {inputType: string; data: string}[]}
  vi.mocked(cdpEval).mockImplementation((expression) => {
    if (expression.includes('window.__thumbjar.state()')) {
      return Promise.resolve({
        text: state.text,
        events: [...state.events],
        keydowns: [],
      })
    }
    throw new Error(`Unexpected typing expression: ${expression}`)
  })
  const device = {
    dumpHierarchy: () => Promise.resolve(xml),
    click: vi.fn(() => Promise.resolve()),
  } as unknown as Device
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-no-input-'))
  const map = structuredClone(fixtureKeyMap)
  const pagesBefore = map.pages.length
  await expect(
    typeMappedText(device, map, 'q', (key) => device.click(...key.center), out),
  ).rejects.toThrow('Gboard typed nothing for the "q" tap.')
  // verifyTyped would have cleared the pages and flipped panelComplete.
  expect(device.click).toHaveBeenCalledTimes(1)
  expect(map.pages.length).toBe(pagesBefore)
  expect(map.panelComplete).toBe(true)
})

test.each([' ', 'Q', ' ab', 'Qab'])(
  'keeps the map when the grid disappears on the first keydown of %j',
  async (text) => {
    const xml = fixture('en-keyboard')
    const key = text.charAt(0)
    let taps = 0
    let reads = 0
    vi.mocked(cdpEval).mockImplementation(() => {
      if (taps) {
        reads++
      }
      return Promise.resolve({
        text: '',
        events: [],
        keydowns: taps ? [{key, keyCode: 229, isComposing: false}] : [],
      })
    })
    const device = {
      dumpHierarchy: () => Promise.resolve(taps ? '<hierarchy/>' : xml),
    } as unknown as Device
    const map = structuredClone(fixtureKeyMap)
    const result = await typeMappedText(
      device,
      map,
      text,
      () => {
        taps++
        return Promise.resolve()
      },
      tmpdir(),
    ).catch((error: unknown) => error)
    if (text.length > 1) {
      expect(result).toBeInstanceOf(Error)
      expect(result).not.toBeInstanceOf(StaleKeyMapError)
      expect((result as Error).message).toContain(
        `received ${JSON.stringify(key)} but the page recorded no input after it. Did not type "ab"`,
      )
    } else {
      expect(result).toBeUndefined()
    }
    expect(taps).toBe(1)
    expect(reads).toBe(4)
    expect(map).toEqual(fixtureKeyMap)
  },
)

test.each(['Q', 'W'])(
  'keydown %j does not excuse a mismatched insertion on the last read',
  async (key) => {
    const xml = fixture('en-keyboard')
    let reads = 0
    vi.mocked(cdpEval).mockImplementation(() =>
      Promise.resolve({
        text: reads++ === 4 ? 'W' : '',
        events: [],
        keydowns: reads > 1 ? [{key, keyCode: 229, isComposing: false}] : [],
      }),
    )
    const device = {
      dumpHierarchy: () => Promise.resolve(xml),
    } as unknown as Device
    const map = structuredClone(fixtureKeyMap)
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-mismatch-'))
    await expect(
      typeMappedText(device, map, 'Q', () => Promise.resolve(), out),
    ).rejects.toBeInstanceOf(StaleKeyMapError)
    expect(map.pages).toEqual([])
  },
)

test('an unidentified keydown and keyup still count as typing nothing and leave the map intact', async () => {
  // The tap-input readback runs on the page's own log, which holds the field's keydown and keyup
  // entries; a key that reached the page and was released but typed nothing is still a tap that typed
  // nothing.
  const xml = fixture('en-keyboard')
    .replaceAll(
      /content-desc="([A-Z])"/g,
      (_, letter: string) => `content-desc="${letter.toLowerCase()}"`,
    )
    .replace('content-desc="Shift enabled"', 'content-desc="Shift"')
  const events: Array<Record<string, unknown>> = []
  const window = {
    __thumbjar: {state: () => ({text: '', events: [...events]})},
  }
  vi.mocked(cdpEval).mockImplementation((expression) =>
    Promise.resolve(new Function('window', `return ${expression}`)(window)),
  )
  const device = {
    dumpHierarchy: () => Promise.resolve(xml),
    click: vi.fn(() => {
      const key = {key: 'Unidentified', keyCode: 229, text: ''}
      events.push({...key, type: 'keydown'}, {...key, type: 'keyup'})
      return Promise.resolve()
    }),
  } as unknown as Device
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-key-only-'))
  const map = structuredClone(fixtureKeyMap)
  await expect(
    typeMappedText(device, map, 'q', (key) => device.click(...key.center), out),
  ).rejects.toThrow('Gboard typed nothing for the "q" tap.')
  expect(map).toEqual(fixtureKeyMap)
  expect(device.click).toHaveBeenCalledTimes(1)
})

test('prepareMappedText removes the scratch iframe even when the attempt aborts during the search', async () => {
  // Without a finally, throwIfAborted() in the catch skipped the frame?.remove()
  // cdpEval. CI would then leave an overlay iframe stealing focus from the page.
  const controller = new AbortController()
  const incomplete = structuredClone(fixtureKeyMap)
  incomplete.panelComplete = false
  // Drop the symbols page so '=' triggers the rich-panel search path.
  incomplete.pages = incomplete.pages.slice(0, 2)
  const removed: string[] = []
  vi.mocked(cdpEval).mockImplementation((expression) => {
    if (
      expression.includes('thumbjar-key-discovery') &&
      expression.includes('createElement')
    ) {
      return Promise.resolve()
    }
    if (expression.includes('?.remove()')) {
      removed.push(expression)
      return Promise.resolve()
    }
    // Any other call during the walk aborts the attempt, mirroring what a
    // timed-out parent attempt does mid-search.
    controller.abort(new Error('attempt aborted'))
    return Promise.reject(controller.signal.reason)
  })
  const device = {
    dumpHierarchy: () => {
      // First the walk touches the device after the iframe exists, then the
      // attempt is aborted via the next cdp call, so the dump rejects with it.
      if (!controller.signal.aborted) {
        controller.abort(new Error('attempt aborted'))
      }
      return Promise.reject(controller.signal.reason)
    },
    click: vi.fn(),
    swipe: vi.fn(),
  } as unknown as Device
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-iframe-leak-'))
  await expect(
    runAbortable(controller.signal, () =>
      prepareMappedText(device, incomplete, ['='], out),
    ),
  ).rejects.toThrow('attempt aborted')
  expect(removed).toHaveLength(1)
})

test('typing accepts a tap whose composition update is committed by an insertText with the same characters', async () => {
  // Some IMEs preview a character with insertCompositionText and then commit
  // it with insertText carrying the same data. Both events are the one tap.
  const upper = fixture('en-keyboard')
  const xml = upper
    .replaceAll(
      /content-desc="([A-Z])"/g,
      (_, letter: string) => `content-desc="${letter.toLowerCase()}"`,
    )
    .replace('content-desc="Shift enabled"', 'content-desc="Shift"')
  const state = {text: '', events: [] as {inputType: string; data: string}[]}
  vi.mocked(cdpEval).mockImplementation((expression) => {
    if (expression.includes('window.__thumbjar.state()')) {
      return Promise.resolve({text: state.text, events: [...state.events]})
    }
    throw new Error(`Unexpected typing expression: ${expression}`)
  })
  const device = {
    dumpHierarchy: () => Promise.resolve(xml),
    click: vi.fn(() => {
      state.events.push({inputType: 'insertCompositionText', data: 'a'})
      state.events.push({inputType: 'insertText', data: 'a'})
      state.text = 'a'
      return Promise.resolve()
    }),
  } as unknown as Device
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-composition-'))
  await typeMappedText(
    device,
    structuredClone(fixtureKeyMap),
    'a',
    (key) => device.click(...key.center),
    out,
  )
  expect(device.click).toHaveBeenCalledTimes(1)
})

test('typing accepts a tap that commits an already open composition alongside its own events', async () => {
  // A previous character left an open composition. The next tap commits it
  // with an insertText carrying the old data, then delivers its own events.
  const upper = fixture('en-keyboard')
  const xml = upper
    .replaceAll(
      /content-desc="([A-Z])"/g,
      (_, letter: string) => `content-desc="${letter.toLowerCase()}"`,
    )
    .replace('content-desc="Shift enabled"', 'content-desc="Shift"')
  const state = {
    text: 'a',
    events: [{inputType: 'insertCompositionText', data: 'a'}] as {
      inputType: string
      data: string
    }[],
  }
  vi.mocked(cdpEval).mockImplementation((expression) => {
    if (expression.includes('window.__thumbjar.state()')) {
      return Promise.resolve({text: state.text, events: [...state.events]})
    }
    throw new Error(`Unexpected typing expression: ${expression}`)
  })
  const device = {
    dumpHierarchy: () => Promise.resolve(xml),
    click: vi.fn(() => {
      state.events.push({inputType: 'insertText', data: 'a'})
      state.events.push({inputType: 'insertText', data: 'b'})
      state.text = 'ab'
      return Promise.resolve()
    }),
  } as unknown as Device
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-commit-'))
  await typeMappedText(
    device,
    structuredClone(fixtureKeyMap),
    'b',
    (key) => device.click(...key.center),
    out,
  )
  expect(device.click).toHaveBeenCalledTimes(1)
})

test('the tap-input readback waits for a page between disconnect and connect, and fails naming `connectJar` when it never connects again', async () => {
  const xml = fixture('en-keyboard')
    .replaceAll(
      /content-desc="([A-Z])"/g,
      (_, letter: string) => `content-desc="${letter.toLowerCase()}"`,
    )
    .replace('content-desc="Shift enabled"', 'content-desc="Shift"')
  const state = {text: '', events: [] as {inputType: string; data: string}[]}
  let disconnectedReads = 1
  const window = {
    get __thumbjar() {
      if (disconnectedReads > 0) {
        disconnectedReads -= 1
        return undefined
      }
      return {state: () => ({text: state.text, events: [...state.events]})}
    },
  }
  vi.mocked(cdpEval).mockImplementation((expression) =>
    Promise.resolve(new Function('window', `return ${expression}`)(window)),
  )
  const device = {
    dumpHierarchy: () => Promise.resolve(xml),
    click: vi.fn(() => {
      state.events.push({inputType: 'insertText', data: 'a'})
      state.text += 'a'
      return Promise.resolve()
    }),
  } as unknown as Device
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-readback-remount-'))
  await typeMappedText(
    device,
    structuredClone(fixtureKeyMap),
    'a',
    (key) => device.click(...key.center),
    out,
  )
  expect(device.click).toHaveBeenCalledTimes(1)

  disconnectedReads = Infinity
  await expect(
    typeMappedText(
      device,
      structuredClone(fixtureKeyMap),
      'a',
      (key) => device.click(...key.center),
      out,
    ),
  ).rejects.toThrow(
    "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
  )
  expect(device.click).toHaveBeenCalledTimes(1)
})
