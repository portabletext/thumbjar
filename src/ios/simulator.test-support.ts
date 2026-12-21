import {readFileSync} from 'node:fs'
import {composing as isComposing} from '../composition.ts'
import {iosKeyboardGrid, type IosKeyboardSession} from './key-map.ts'

export const ipadPages = [
  'ipad-auto',
  'ipad-letters',
  'ipad-manual',
  'ipad-numbers',
  'ipad-symbols',
] as const

const PAGES = [
  ...ipadPages,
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

const DUMPED = [
  'english-letters-space',
  'english-letters-reloaded',
  'english-uppercase-reloaded',
  'english-numbers-reloaded',
  'english-symbols-reloaded',
  'romaji-letters',
  'romaji-numbers',
  'romaji-symbols',
  'romaji-uppercase-halfwidth',
  'romaji-uppercase-fullwidth',
] as const

/**
 * Keyboards read from an iPhone 16 Pro simulator on iOS 18.3.1, each trimmed to the keyboard element of the dumped
 * source its file names. They have no globe, which is outside the keyboard element.
 */
export const dumped = Object.fromEntries(
  DUMPED.map((page) => [
    page,
    readFileSync(
      new URL(`../fixtures/ios-dump5-${page}.xml`, import.meta.url),
      'utf8',
    ),
  ]),
) as Record<(typeof DUMPED)[number], string>

const TIP =
  '<XCUIElementTypeButton type="XCUIElementTypeButton" name="続ける" label="続ける" x="40" y="700" width="322" height="50"/>'

/** The page with iOS's quick-switch tip over it. The source still lists the keys behind the tip. */
function withTip(source: string): string {
  return source.replace(
    /(<\/XCUIElementTypeWindow>\s*<\/XCUIElementTypeApplication>)/,
    `<XCUIElementTypeOther><XCUIElementTypeStaticText/><XCUIElementTypeTextView enabled="false"/>${TIP}</XCUIElementTypeOther>$1`,
  )
}

/** English letters with `q` renamed, which no layout fingerprint matches. */
export function unknown(letter: string): string {
  return xml['english-letters'].replaceAll('"q"', `"${letter}"`)
}

/** The names iOS gives the captured keyboards, which the globe's value shows. Other pages go by their own name. */
const KEYBOARDS: Record<string, string> = {
  romaji: '日本語ローマ字',
  kana: '日本語かな',
  english: 'English (Japan)',
}

/**
 * A Romaji page while a composition is open: space is `次候補` (next candidate), and Return stays `改行` as on
 * iOS 26.2 (run 48818576912). Nothing else on the page changes.
 */
export function composing(source: string): string {
  return source.replace(
    'name="空白" label="空白"',
    'name="次候補" label="次候補"',
  )
}

/**
 * A simulated iPhone over the captured pages. A tap is matched to a key by its center on the page on screen.
 * Each page's transitions follow the measured keyboard: `more` toggles letters and numbers, `shift` toggles
 * letters and uppercase and numbers and symbols, a capital letter types and returns to the letters, and the
 * globe moves through `cycle`. On a page in `cycle` the globe's value names the keyboard it moves to, as on iOS.
 *
 * With `composes`, Romaji types into a composition: each letter, number or symbol adds to it, a switch to
 * another page ends it without typing, and Return commits it. A key in `candidates` opens a
 * list of candidates instead, the way `顔文字` types `^_^` and opens the letters: space (`次候補`) types the next
 * candidate, starting from the first, and shift types the one after and ends it. While either is open the pages
 * read as `composing` shows. Clearing the field leaves it open, and the keyboard writes it back over the emptied
 * field on the next key.
 */
export function simulator(
  start: string,
  {
    cycle = [] as string[],
    extra = {} as Record<string, string>,
    tipOnFirstGlobe = false,
    tipOnEveryGlobe = false,
    clearShifts = false,
    composes = false,
    candidates = {} as Record<string, string[]>,
    clearLag = 0,
    globeLag = 0,
    keyLag = 0,
    ignoreFirstIpadDeleteOnRestore = false,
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
    // Deletes the fake ignored, so a test can tell its trigger fired.
    ignoredDeletes: 0,
    events: [] as Array<{type: string}>,
    // The open composition: its text, its candidates if it has any, and how much of the field's end it is.
    composition: undefined as
      | {text: string; candidates?: string[]; shown: number; marked: number}
      | undefined,
  }
  const edges: Partial<Record<string, Record<string, string>>> = {
    'ipad-auto': {shift: 'ipad-letters', more: 'ipad-numbers'},
    'ipad-letters': {shift: 'ipad-manual', more: 'ipad-numbers'},
    'ipad-manual': {shift: 'ipad-letters', more: 'ipad-numbers'},
    'ipad-numbers': {
      shift: 'ipad-symbols',
      symbols: 'ipad-symbols',
      more: 'ipad-letters',
    },
    'ipad-symbols': {
      shift: 'ipad-numbers',
      numbers: 'ipad-numbers',
      more: 'ipad-letters',
    },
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
    全角空白: '\u3000',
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
  // A dumped keyboard on its own has no globe.
  const globeNode =
    /<XCUIElementTypeButton ([^>]*name="次のキーボード"[^>]*)>/.exec(
      pages[start]!,
    )?.[1]
  const globe = globeNode === undefined ? undefined : center(globeNode)
  const tip = center(TIP)
  const next = (page: string) =>
    cycle[(cycle.indexOf(page) + 1) % cycle.length]!
  const shown = (page: string) =>
    state.composition ? composing(pages[page]!) : pages[page]!
  const withNext = (page: string) => {
    if (!cycle.includes(page)) {
      return shown(page)
    }
    const name = next(page)
    const value = KEYBOARDS[name.split('-')[0]!] ?? name
    return shown(page).replace(
      /(<XCUIElementTypeButton [^>]*)value="[^"]*"([^>]*name="次のキーボード")/,
      `$1value="${value}"$2`,
    )
  }
  let globeTaps = 0
  let pending: {page: string; reads: number} | undefined
  let tipReads = -1
  let clearReads = -1
  // The keyboard writes the composition over the end of the field it last wrote, which a clear may have emptied.
  const write = (text: string) => {
    const composition = state.composition!
    state.text =
      state.text.slice(0, state.text.length - composition.marked) + text
    composition.text = text
    composition.marked = text.length
  }
  const clear = () => {
    state.text = ''
    if (state.composition) {
      state.composition.marked = 0
    }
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
      const page = withNext(state.page)
      return Promise.resolve(state.tip ? withTip(page) : page)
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
      if (globe && x === globe[0] && y === globe[1]) {
        state.taps.push('globe')
        if (tipOnEveryGlobe || (tipOnFirstGlobe && globeTaps++ === 0)) {
          state.tip = true
          return Promise.resolve()
        }
        // A tap before the last one landed moves on from the keyboard that one is switching to.
        const to = next(pending?.page ?? state.page)
        if (globeLag) {
          pending = {page: to, reads: globeLag}
        } else {
          state.page = to
        }
        return Promise.resolve()
      }
      const key = iosKeyboardGrid(shown(state.page)).find(
        ({center}) => center[0] === x && center[1] === y,
      )
      if (!key) {
        throw new Error(`No key at ${x}, ${y} on ${state.page}`)
      }
      state.taps.push(key.id)
      const composition = state.composition
      const open = composition?.candidates
      if (open && (key.id === '次候補' || key.id === 'shift')) {
        composition.shown = (composition.shown + 1) % open.length
        write(open[composition.shown]!)
        // Shift picks the candidate and ends the composition, staying on the page.
        if (key.id === 'shift') {
          state.composition = undefined
          state.events.push({type: 'compositionend'})
        }
        return Promise.resolve()
      }
      if (composition && key.id === 'Return') {
        write(composition.text)
        state.composition = undefined
        state.events.push({type: 'compositionend'})
        return Promise.resolve()
      }
      const list = candidates[key.id]
      if (list) {
        // The first 次候補 picks the first candidate, which the key already typed.
        state.composition = {text: '', candidates: list, shown: -1, marked: 0}
        state.events.push({type: 'compositionstart'})
        write(list[0]!)
        state.page = state.page.replace(/-(numbers|symbols)$/, '-letters')
        return Promise.resolve()
      }
      const to =
        state.page === 'ipad-letters' && key.id === 'delete' && !state.text
          ? 'ipad-auto'
          : edges[state.page]?.[key.id]
      if (
        to === 'ipad-auto' &&
        ignoreFirstIpadDeleteOnRestore &&
        state.taps.at(-3) === 'shift' &&
        state.taps.at(-2) === 'more'
      ) {
        ignoreFirstIpadDeleteOnRestore = false
        state.ignoredDeletes++
        return Promise.resolve()
      }
      if (to) {
        if (state.composition) {
          state.composition = undefined
          state.events.push({type: 'compositionend'})
        }
        if (keyLag) {
          pending = {page: to, reads: keyLag}
        } else {
          state.page = to
        }
        return Promise.resolve()
      }
      const text =
        typed[key.id] ?? ([...key.label].length === 1 ? key.label : undefined)
      if (text === undefined) {
        return Promise.resolve()
      }
      if (composes && state.page.startsWith('romaji-') && key.id !== '空白') {
        if (!state.composition) {
          state.composition = {text: '', shown: 0, marked: 0}
          state.events.push({type: 'compositionstart'})
        }
        write(state.composition.text + text)
      } else {
        state.text += text
      }
      if (
        state.page === 'ipad-letters' &&
        text === ' ' &&
        state.taps.at(-2) === '.'
      ) {
        state.page = 'ipad-auto'
      } else if (state.page === 'ipad-auto' || state.page === 'ipad-manual') {
        state.page = 'ipad-letters'
      } else if (state.page.endsWith('-uppercase')) {
        state.page = state.page.replace('uppercase', 'letters')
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
    composing() {
      return Promise.resolve(isComposing(state.events))
    },
  }
  return {session, state}
}
