import {readFileSync} from 'node:fs'
import {iosKeyboardGrid, type IosKeyboardSession} from './key-map.ts'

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
export type Page = (typeof PAGES)[number]

export const xml = Object.fromEntries(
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
export function unknown(letter: string): string {
  return xml['english-letters'].replaceAll('"q"', `"${letter}"`)
}

/**
 * A simulated iPhone over the captured pages. A tap is matched to a key by its center on the page on screen.
 * Each page's transitions follow the measured keyboard: `more` toggles letters and numbers, `shift` toggles
 * letters and uppercase and numbers and symbols, a capital letter types and returns to the letters, and the
 * globe moves through `cycle`.
 */
export function simulator(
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
