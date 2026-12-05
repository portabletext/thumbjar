// The characters a `compose` step's `text` types off the letter layout: the keys of Gboard's English symbol
// layout, and on Japanese QWERTY the keys of the numeric pad and of the rich symbol panel the pad's
// `記号キーボード` opens. The layouts and the way between them come from recorded dumps in `src/fixtures/`.
// Which keys a layout has is read off the live dump, so the driver types any character Gboard shows a key for.

import type {Device} from '../device/u2.ts'
import {currentSignal, phase, pyRepr, sleep} from '../device/util.ts'
import type {ResolvedRunOptions} from '../steps.ts'
import {
  nodeBounds,
  packageNodes,
  parseXml,
  type PackageNode,
} from './hierarchy.ts'

const GBOARD = 'com.google.android.inputmethod.latin'

type Keyboard = ResolvedRunOptions['keyboard']

/**
 * Gboard's names for the keys it does not label with their character, on each keyboard, by the character each
 * types. Every name is on a recorded dump of a layout that types. A name is here only when it says which
 * character the key types: the panel's 円記号 can be `¥` or `￥`, 華氏 `℉` or `°F`, and 数記号 `#`, `♯` or
 * `№`, and no dump shows which, so a `text` with that character finds no key.
 */
export const NAMED_KEYS: Record<Keyboard, Record<string, string>> = {
  en: {
    // `en-symbols.xml`.
    'underline': '_',
    'Dash': '-',
    'Plus': '+',
    'Left parenthesis': '(',
    'Right parenthesis': ')',
    'slash': '/',
    'Apostrophe': "'",
    'Colon': ':',
    'Semicolon': ';',
    'Exclamation': '!',
    'Question mark': '?',
    'Space': ' ',
  },
  ja: {
    // `ja-numbers.xml` and the 一般 tab of `ja-rich-symbols.xml`.
    'スペース': ' ',
    '感嘆符': '!',
    'サーカムフレックス アクセント': '^',
    '左かっこ': '(',
    '右かっこ': ')',
    'アポストロフィ': "'",
    '引用符': '"',
    '等号': '=',
    '下線': '_',
    'グレイヴ': '`',
    'コロン': ':',
    'セミコロン': ';',
    '疑問符': '?',
    'チルダ': '~',
    '縦線': '|',
    'プラス': '+',
    'ダッシュ': '-',
    'バックスラッシュ': '\\',
    'スラッシュ': '/',
    '左角かっこ': '[',
    '右角かっこ': ']',
    '左中かっこ': '{',
    '右中かっこ': '}',
    '小なり記号': '<',
    '大なり記号': '>',
    '左二重引用符': '“',
    '右二重引用符': '”',
    '中点': '・',
    '左引用符': '‘',
    '右引用符': '’',
    '倒立感嘆符': '¡',
    '倒立疑問符': '¿',
    'セント記号': '¢',
    '節記号': '§',
    'ダガー': '†',
    'ダブルダガー': '‡',
    '2 点リーダー': '‥',
    '省略記号': '…',
    'パーミル記号': '‰',
  },
}

/**
 * The character a key labelled `label` types on `keyboard`, or `undefined` for a key that types none
 * `text` asks for. A key labelled with one character that is not a letter types that character. A key
 * labelled with a letter is one the step never taps, such as the numeric pad's arrow `左`, and any other
 * label types a character only as Gboard's name for it in `NAMED_KEYS`.
 */
export function keyCharacter(
  keyboard: Keyboard,
  label: string,
): string | undefined {
  const named = NAMED_KEYS[keyboard][label]
  if (named !== undefined) {
    return named
  }
  return [...label].length === 1 && !/\p{L}/u.test(label) ? label : undefined
}

/**
 * Whether `text` types `character` off the letter layout on `keyboard`: every character but English `a`
 * to `z` and `A` to `Z`, which the letters type, a capital with Shift.
 */
export function typedOffLetters(
  keyboard: Keyboard,
  character: string,
): boolean {
  return !(keyboard === 'en' && /^[a-zA-Z]$/.test(character))
}

/**
 * The characters a recorded long press on a key offers, which a tap that lands as a long press can type
 * instead of the key's own character.
 */
export const POPUPS: Record<
  Keyboard,
  Record<string, {label: string; popup: string[]}>
> = {
  en: {'-': {label: 'Dash', popup: ['—', '_', '–', '·']}},
  ja: {'-': {label: 'ダッシュ', popup: ['・', '–', '_', '—']}},
}

// The resource ids of Gboard's keys that lead from one layout to another, the same in every language while
// their labels follow the layout's language. One id can lead to different layouts on different layouts.
const SWITCH_TO_SYMBOL = 'key_pos_switch_to_symbol'
const BACK_TO_PRIME = 'key_pos_back_to_prime'
const SWITCH_HIRAGANA_ALPHABET = 'key_pos_switch_hiragana_alphabet'

/**
 * Gboard's layouts on each keyboard, from the recorded dumps, by the resource id of the key that leads to
 * each layout next to it. A dump shows a layout when it has every one of those keys and every key in
 * `shows`, which tells apart Japanese layouts whose keys to the next layouts share their ids. `letters` is
 * the letter layout the step starts and ends on. A layout with `types` types the characters `keyCharacter`
 * reads off its live dump's keys. English opens its symbol layout with `key_pos_switch_to_symbol`, labelled
 * `Symbol keyboard`, and `key_pos_back_to_prime`, `Letter keyboard`, closes it. Japanese QWERTY, with its
 * `key_pos_qwerty_globe`, reaches the numeric pad through the ASCII alphabet layout, whose own keys type
 * nothing here: its `key_pos_switch_to_symbol` (`アルファベット入力キーボード`) opens the alphabet, which has a
 * Shift key, and the alphabet's `key_pos_switch_hiragana_alphabet` (`数字キーボード`) opens the pad, with its
 * twelve `key_pos_ja_12keys_*` keys. The pad's `key_pos_switch_to_symbol` (`記号キーボード`) opens the rich
 * symbol panel, the panel's `key_pos_back_to_prime` (`文字キーボード`) leads back to the pad, and the pad's
 * `key_pos_switch_hiragana_alphabet` (`かな入力キーボード`) leads back to romaji. A key in `returns` opens
 * that layout when tapped once another key typed on this visit to the layout, as English Space does: Gboard
 * returns to the letters by itself after `- ` (the fail dump of a device run shows the letter layout and the
 * page text `- `), and stays on the symbols after a Space it typed first (a device run's fail dump after
 * `Hello ` shows the symbols), as AOSP's keyboard switcher does. A first Space, and any other layout change
 * after a key, is read off the next dump.
 */
export const LAYOUTS: Record<
  Keyboard,
  Record<
    string,
    {
      next: Record<string, string>
      shows?: string[]
      types?: true
      returns?: Record<string, string>
    }
  >
> = {
  en: {
    letters: {next: {symbols: SWITCH_TO_SYMBOL}},
    symbols: {
      next: {letters: BACK_TO_PRIME},
      types: true,
      returns: {key_pos_space: 'letters'},
    },
  },
  ja: {
    letters: {
      next: {alphabet: SWITCH_TO_SYMBOL},
      shows: ['key_pos_qwerty_globe'],
    },
    alphabet: {
      next: {pad: SWITCH_HIRAGANA_ALPHABET},
      shows: ['key_pos_shift'],
    },
    pad: {
      next: {richSymbols: SWITCH_TO_SYMBOL, letters: SWITCH_HIRAGANA_ALPHABET},
      shows: ['key_pos_ja_12keys_1'],
      types: true,
    },
    richSymbols: {next: {pad: BACK_TO_PRIME}, types: true},
  },
}

/** How many dumps a layout gets to show itself, half a second apart. */
const LAYOUT_DUMPS = 8

/** How many swipes a key a scrollable container cuts off gets to come into full view. */
const KEY_SCROLLS = 3

/** A labelled key that a scrollable container of Gboard's cuts off at its top or bottom edge. */
export type CutOffKey = {
  label: string
  center: [number, number]
  edge: 'top' | 'bottom'
  /** How many pixels of the key's height the container hides, against its tallest key. */
  hidden: number
  container: [number, number, number, number]
}

/**
 * The keys a dump shows cut off by a scrollable container: each labelled Gboard node inside a container
 * marked `scrollable` that is shorter than the container's tallest key and touches its top or bottom edge.
 * The rest of such a key is scrolled out of view, as the bottom row of the 記号キーボード panel in
 * `ja-rich-symbols.xml`, and a tap on the sliver may miss it.
 */
export function cutOffKeys(xml: string): CutOffKey[] {
  const nodes = parseXml(xml)
    .filter((node) => node.tag === 'node' && node.attrs.package === GBOARD)
    .map((node) => ({
      label: node.attrs['content-desc'] || node.attrs.text || '',
      scrollable: node.attrs.scrollable === 'true',
      bounds: nodeBounds(node),
    }))
  const cut = new Map<string, CutOffKey>()
  for (const container of nodes.filter((node) => node.scrollable)) {
    const [left, top, right, bottom] = container.bounds
    const keys = nodes.filter(
      ({label, bounds}) =>
        label !== '' &&
        bounds[0] >= left &&
        bounds[1] >= top &&
        bounds[2] <= right &&
        bounds[3] <= bottom,
    )
    const tallest = Math.max(
      0,
      ...keys.map(({bounds}) => bounds[3] - bounds[1]),
    )
    for (const {label, bounds} of keys) {
      const height = bounds[3] - bounds[1]
      const edge =
        height >= tallest
          ? undefined
          : bounds[1] === top
            ? 'top'
            : bounds[3] === bottom
              ? 'bottom'
              : undefined
      if (edge === undefined) {
        continue
      }
      const center: [number, number] = [
        Math.floor((bounds[0] + bounds[2]) / 2),
        Math.floor((bounds[1] + bounds[3]) / 2),
      ]
      // A container inside another with the same keys, as the panel's grid in its pager, cuts them once.
      cut.set(`${label} ${center.join(',')}`, {
        label,
        center,
        edge,
        hidden: tallest - height,
        container: container.bounds,
      })
    }
  }
  return [...cut.values()]
}

/** A tab of a Gboard panel's tab strip, and whether the panel shows it. */
export type PanelTab = {
  label: string
  center: [number, number]
  selected: boolean
}

/** The id of the strip of tabs over the key grid of Gboard's rich symbol panel. */
const TAB_STRIP = `${GBOARD}:id/keyboard_expression_header_middle_element_container`

/**
 * The tabs a dump shows over a panel's key grid, in their order: each labelled Gboard node inside the tab
 * strip, the one marked `selected` the tab the grid shows. The 記号キーボード panel's tabs, 履歴 一般 括弧
 * 矢印 数学 数字 図形 in `ja-rich-symbols.xml`, each show other keys, and the panel opens on 履歴, the keys
 * typed last, once a key on it has typed (`ja-rich-symbols-history.xml`, the fail dump of a device run).
 */
export function panelTabs(xml: string): PanelTab[] {
  const nodes = parseXml(xml).filter(
    (node) => node.tag === 'node' && node.attrs.package === GBOARD,
  )
  const strip = nodes.find((node) => node.attrs['resource-id'] === TAB_STRIP)
  if (strip === undefined) {
    return []
  }
  const [left, top, right, bottom] = nodeBounds(strip)
  return nodes.flatMap((node) => {
    const label = node.attrs['content-desc'] || node.attrs.text || ''
    const bounds = nodeBounds(node)
    return label !== '' &&
      bounds[0] >= left &&
      bounds[1] >= top &&
      bounds[2] <= right &&
      bounds[3] <= bottom
      ? [
          {
            label,
            center: [
              Math.floor((bounds[0] + bounds[2]) / 2),
              Math.floor((bounds[1] + bounds[3]) / 2),
            ] as [number, number],
            selected: node.attrs.selected === 'true',
          },
        ]
      : []
  })
}

/**
 * Swipe `key`'s container to bring the key's hidden part into view: up for a key cut off at the bottom,
 * down for one cut off at the top. The swipe runs by the hidden part and half a key more, which covers the
 * distance a drag moves before it scrolls, and waits for the scroll to settle. Whether the key came into
 * full view is read off the next dump.
 */
async function scrollIntoView(device: Device, key: CutOffKey): Promise<void> {
  const [left, top, right, bottom] = key.container
  const x = Math.floor((left + right) / 2)
  const middle = Math.floor((top + bottom) / 2)
  const half = Math.min(
    Math.ceil((key.hidden + key.hidden / 2) / 2),
    Math.floor((bottom - top) / 2) - 1,
  )
  phase(
    `scrolling ${pyRepr(key.label)} into view, cut off at the ${key.edge} of its container by ${key.hidden}px`,
  )
  if (key.edge === 'bottom') {
    await device.swipe(x, middle + half, x, middle - half, 0.4)
  } else {
    await device.swipe(x, middle - half, x, middle + half, 0.4)
  }
  await sleep(0.5)
}

/**
 * Type `text` off the letter layout and come back to it, in any order. Each character is tapped through
 * `tap`, which marks the call's input sent, on the nearest layout whose dump has its key, and the step ends
 * back on the letters. A layout with tabs, as the 記号キーボード panel, is read tab by tab: a character the
 * tab shown has no key for is looked for on the tab whose read had its key, then on each tab not read yet,
 * before the driver moves to another layout. A key a scrollable container cuts off is swiped into full view,
 * read on a fresh dump, before it is tapped. Each layout is read on a fresh dump, read again until it shows
 * the layout and tab the driver switched to, so a dump from before the switch never reads as the new one.
 * The driver taps a layout key only on a dump that shows the layout it is on, and takes a layout a key moved
 * Gboard to from the next dump. A layout or tab that never shows itself, a character no layout has a key
 * for, or a key that stays cut off, is a driver fault. A step that fails hands `failed` the last dump it
 * read, which shows where Gboard was, and still takes Gboard back to the letters, so the next step or call
 * starts on them.
 */
export async function typeSymbols(
  device: Device,
  keyboard: Keyboard,
  text: string,
  tap: (label: string, center: [number, number]) => Promise<void>,
  failed: (xml: string) => void = () => {},
): Promise<void> {
  const layouts = LAYOUTS[keyboard]
  // The last dump read, which shows where Gboard was when the step failed.
  let last: string | undefined
  // Each layout's reads, by the tab they show, `''` on a layout with no tabs.
  const seen = new Map<string, Map<string, PackageNode[]>>()
  // The tabs each layout's last read showed.
  const tabs = new Map<string, PanelTab[]>()
  let layout = 'letters'
  // Whether Gboard was sent to `layout`, so a dump of any other layout is one from before the switch.
  let switched = true
  let unsettled = false
  // The tab the driver tapped, so a dump of another tab is one from before the switch.
  let tab: string | undefined
  // Whether a key other than one in `returns` typed since Gboard showed `layout`, after which a key in
  // `returns` leaves it.
  let typedHere = false
  const show = async () => {
    if (unsettled) {
      unsettled = false
      let before = await dumpedLayout(device, layouts)
      for (let dump = 1; dump < LAYOUT_DUMPS; dump++) {
        await sleep(0.5)
        const now = await dumpedLayout(device, layouts)
        if (now !== undefined && now === before) {
          break
        }
        before = now
      }
    }
    for (let dump = 0; ; dump++) {
      const shown = await showLayout(device, layouts, layout, switched)
      last = shown.xml
      const shownTabs = panelTabs(shown.xml)
      const selected = shownTabs.find((each) => each.selected)?.label ?? ''
      if (tab !== undefined && selected !== tab) {
        if (dump === LAYOUT_DUMPS - 1) {
          throw new Error(
            `Gboard did not show tab ${pyRepr(tab)} of layout ${pyRepr(shown.layout)} in ${LAYOUT_DUMPS} dumps, it shows ${pyRepr(selected)}`,
          )
        }
        await sleep(0.5)
        continue
      }
      if (shown.layout !== layout) {
        typedHere = false
      }
      layout = shown.layout
      switched = false
      tab = undefined
      tabs.set(layout, shownTabs)
      seen.set(
        layout,
        (seen.get(layout) ?? new Map()).set(selected, shown.nodes),
      )
      return {...shown, tabs: shownTabs}
    }
  }
  const typesOn = (nodes: PackageNode[], character: string) =>
    nodes.some((node) => keyCharacter(keyboard, node.label) === character)
  const moveTowards = async (nodes: PackageNode[], target: string) => {
    const [step] = routeTo(layouts, layout, (name) => name === target)
    const key = nodes.find((node) => node.id === step!.key)!
    await device.click(...key.center)
    layout = step!.to
    switched = true
    typedHere = false
  }
  const typeAll = async () => {
    for (const character of text) {
      let scrolls = 0
      for (;;) {
        const {nodes, xml, tabs: shownTabs} = await show()
        const types = layouts[layout]!.types
        const key = types
          ? nodes.find(
              (node) => keyCharacter(keyboard, node.label) === character,
            )
          : undefined
        const cut =
          key &&
          cutOffKeys(xml).find(
            ({label, center}) =>
              label === key.label &&
              center[0] === key.center[0] &&
              center[1] === key.center[1],
          )
        if (cut !== undefined) {
          if (scrolls === KEY_SCROLLS) {
            throw new Error(
              `Gboard's ${pyRepr(cut.label)} key stayed cut off at the ${cut.edge} of its container after ${KEY_SCROLLS} swipes`,
            )
          }
          scrolls += 1
          await scrollIntoView(device, cut)
          continue
        }
        if (key !== undefined) {
          await tap(character, key.center)
          const returned = layouts[layout]!.returns?.[key.id]
          if (returned === undefined) {
            typedHere = true
          } else if (typedHere) {
            layout = returned
            switched = true
            typedHere = false
          } else {
            // A Space typed first may or may not leave the symbols, and the next dump can still show the page
            // from before it, so the page is only read once two dumps in a row agree.
            unsettled = true
          }
          // Paces taps at a typist's speed, as `tapKey` does.
          await sleep(0.4)
          break
        }
        const next = whereNext(layouts, layout, seen, tabs, (nodes) =>
          typesOn(nodes, character),
        )
        if (next === undefined) {
          throw new Error(
            `no Gboard layout has a key for ${pyRepr(character)}, read: ${pyRepr([...seen.keys()])}`,
          )
        }
        if (next.layout !== layout) {
          await moveTowards(nodes, next.layout)
          continue
        }
        const other = shownTabs.find(({label}) => label === next.tab)!
        phase(
          `looking for ${pyRepr(character)} on tab ${pyRepr(other.label)} of ${pyRepr(layout)}`,
        )
        await device.click(...other.center)
        tab = other.label
      }
    }
  }
  const backToLetters = async () => {
    for (let shown = await show(); layout !== 'letters'; shown = await show()) {
      await moveTowards(shown.nodes, 'letters')
    }
  }
  try {
    await typeAll()
  } catch (error) {
    if (last !== undefined) {
      failed(last)
    }
    if (currentSignal()?.aborted) {
      throw error
    }
    // Gboard keeps its layout across Chrome's restarts, so a step that fails on a symbol layout would start
    // the next one there, as a device run's next test started on the numeric pad. An aborted attempt sends
    // the device nothing more. Otherwise take Gboard back to the letters from wherever the next dump shows
    // it, and fail with the step's own error.
    switched = false
    tab = undefined
    try {
      await backToLetters()
      phase('back on the letter layout after the failure')
    } catch (cleanup) {
      phase(`could not take Gboard back to the letters: ${String(cleanup)}`)
    }
    throw error
  }
  await backToLetters()
  phase(`typed ${pyRepr(text)} off the letter layout`)
}

/**
 * Where to look next for a key `has` finds, from `from`'s tab the driver just read without the key: the
 * nearest layout that types, `from` first, with a tab or a read that had the key, then the nearest with a
 * tab or a layout not read yet. `tab` is the tab to open when the layout is `from`. `undefined` when every
 * tab of every layout that types was read without the key.
 */
function whereNext(
  layouts: (typeof LAYOUTS)[Keyboard],
  from: string,
  seen: Map<string, Map<string, PackageNode[]>>,
  tabs: Map<string, PanelTab[]>,
  has: (nodes: PackageNode[]) => boolean,
): {layout: string; tab?: string} | undefined {
  const order = [from]
  for (const name of order) {
    for (const to of Object.keys(layouts[name]!.next)) {
      if (!order.includes(to)) {
        order.push(to)
      }
    }
  }
  const typing = order.filter((name) => layouts[name]!.types)
  const tabWith = (name: string) =>
    (tabs.get(name) ?? []).find(({label}) => {
      const nodes = seen.get(name)?.get(label)
      return nodes !== undefined && has(nodes)
    })?.label
  const unreadTab = (name: string) =>
    (tabs.get(name) ?? []).find(({label}) => !seen.get(name)?.has(label))?.label
  for (const name of typing) {
    const reads = seen.get(name)
    if (name === from) {
      const tab = tabWith(name)
      if (tab !== undefined) {
        return {layout: name, tab}
      }
    } else if (reads !== undefined && [...reads.values()].some(has)) {
      return {layout: name}
    }
  }
  for (const name of typing) {
    const reads = seen.get(name)
    if (name === from) {
      const tab = unreadTab(name)
      if (tab !== undefined) {
        return {layout: name, tab}
      }
    } else if (reads === undefined || unreadTab(name) !== undefined) {
      return {layout: name}
    }
  }
  return undefined
}

function routeTo(
  layouts: (typeof LAYOUTS)[Keyboard],
  from: string,
  wanted: (name: string) => boolean,
): Array<{key: string; to: string}> {
  const paths = new Map<string, Array<{key: string; to: string}>>([[from, []]])
  const queue = [from]
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const path = paths.get(name)!
    if (wanted(name)) {
      return path
    }
    for (const [to, key] of Object.entries(layouts[name]!.next)) {
      if (!paths.has(to)) {
        paths.set(to, [...path, {key, to}])
        queue.push(to)
      }
    }
  }
  throw new Error(`no recorded Gboard layout from ${pyRepr(from)} has the key`)
}

/** The layout a dump's nodes show, by the ids of the keys that lead on from it, or `undefined` for none. */
export function shownLayout(
  layouts: (typeof LAYOUTS)[Keyboard],
  nodes: PackageNode[],
): string | undefined {
  return Object.keys(layouts).find((name) =>
    [
      ...Object.values(layouts[name]!.next),
      ...(layouts[name]!.shows ?? []),
    ].every((id) => nodes.some((node) => node.id === id)),
  )
}

/**
 * Read dumps until one shows `layout`. A dump can still show the layout the driver just left, so after a
 * switch only `layout` counts. Otherwise Gboard may have moved by itself after the last key, and a dump of
 * another layout is where it went.
 */
async function showLayout(
  device: Device,
  layouts: (typeof LAYOUTS)[Keyboard],
  layout: string,
  switched: boolean,
): Promise<{layout: string; nodes: PackageNode[]; xml: string}> {
  let nodes: PackageNode[] = []
  for (let dump = 0; dump < LAYOUT_DUMPS; dump++) {
    const xml = await device.dumpHierarchy()
    nodes = packageNodes(xml, GBOARD)
    const shown = shownLayout(layouts, nodes)
    if (shown === layout || (!switched && shown !== undefined)) {
      if (shown !== layout) {
        phase(
          `Gboard moved from ${pyRepr(layout)} to ${pyRepr(shown)} by itself`,
        )
      }
      return {layout: shown, nodes, xml}
    }
    await sleep(0.5)
  }
  throw new Error(
    `Gboard did not show layout ${pyRepr(layout)} in ${LAYOUT_DUMPS} dumps, labels: ${pyRepr(nodes.map((node) => node.label).slice(0, 80))}`,
  )
}

/** The layout one dump of Gboard shows, `undefined` when it shows none the driver knows. */
async function dumpedLayout(
  device: Device,
  layouts: (typeof LAYOUTS)[Keyboard],
): Promise<string | undefined> {
  return shownLayout(
    layouts,
    packageNodes(await device.dumpHierarchy(), GBOARD),
  )
}
