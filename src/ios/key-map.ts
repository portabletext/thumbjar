import {parseXml, type XmlNode} from '../gboard/hierarchy.ts'
import {
  followKeyRoute,
  graphemes,
  pageIdentity,
  routeToCharacter,
  routeToPage,
  typedSince,
  verifyTyped,
  type ClassifiedKey,
  type Key,
  type KeyboardWalkBackend,
  type KeyMap,
  type KeyPage,
  type TapInput,
} from '../key-map.ts'

/**
 * What the iOS key walk needs from an Appium XCUITest session in the native context. `source` is
 * `mobile: source` with `{format: 'xml', excludedAttributes: 'visible,accessible,index,traits,enabled'}`, about
 * 56 ms on an iPhone 16 Pro simulator against about 390 ms for `GET /source`. `tapAt` taps screen points.
 */
export type IosKeyboardSession = IosKeys & {
  fieldValue(): Promise<string>
  clearField(): Promise<void>
}

/** The keyboard alone: its native source and taps at screen points. */
export type IosKeys = {
  source(): Promise<string>
  tapAt(x: number, y: number): Promise<void>
}

export type IosLayout = 'romaji' | 'english' | 'kana'

/** The keyboard a project's `keyboard` types on: its BCP-47 tag, which keys the cached map, and its layout. */
export function iosKeyboard(keyboard: 'en' | 'ja'): {
  tag: string
  layout: IosLayout
} {
  return keyboard === 'ja'
    ? {tag: 'ja-JP', layout: 'romaji'}
    : {tag: 'en-US', layout: 'english'}
}

type IosKey = Key & {center: [number, number]}

/** Keys and buttons of the keyboard that don't type or move between the layout's pages. */
const EXCLUDED = new Set([
  'delete',
  'Return',
  '次のキーボード',
  'Next keyboard',
  'dictation',
  '絵文字',
  'Emoji',
])

/** The globe. Its value names an MRU "next" keyboard and lags a tap, so it never says which layout is on screen. */
const GLOBE = new Set(['次のキーボード', 'Next keyboard'])

/**
 * The button of iOS's "キーボードを素早く切り替える" tip, which the first globe tap after a boot shows over the
 * keyboard. The source still lists the keys behind it, and later globe taps do nothing until it is dismissed.
 */
const TIP = new Set(['続ける', 'Continue'])

const QWERTY = 'qwertyuiop'

function center(node: XmlNode): [number, number] {
  const number = (name: string) => {
    const value = node.attrs[name]
    if (value === undefined || !/^[+-]?\d+(\.\d+)?$/.test(value)) {
      throw new Error(`invalid ${name} ${value} on ${node.attrs.name}`)
    }
    return Number(value)
  }
  return [
    Math.floor(number('x') + number('width') / 2),
    Math.floor(number('y') + number('height') / 2),
  ]
}

function isKeyNode({tag}: XmlNode): boolean {
  return tag === 'XCUIElementTypeKey' || tag === 'XCUIElementTypeButton'
}

/**
 * The keys inside the keyboard's `UIKeyboardLayoutStar Preview` element in document order, without
 * `Padding-*`. The globe, dictation and Safari's 前へ/次へ/完了 bar are outside that element.
 */
export function iosKeyboardGrid(xml: string): IosKey[] {
  const nodes = parseXml(xml)
  const start = nodes.findIndex(
    ({attrs}) => attrs.name === 'UIKeyboardLayoutStar Preview',
  )
  if (start < 0) {
    return []
  }
  const depth = nodes[start]!.depth
  const keys: IosKey[] = []
  for (const node of nodes.slice(start + 1)) {
    if (node.depth <= depth) {
      break
    }
    const id = node.attrs.name ?? ''
    if (!isKeyNode(node) || !id || id.startsWith('Padding-')) {
      continue
    }
    keys.push({
      id,
      label: node.attrs.label ?? '',
      slot: keys.length,
      center: center(node),
    })
  }
  return keys
}

export function iosWalkableKeys(keys: IosKey[]): IosKey[] {
  return keys.filter(({id}) => !EXCLUDED.has(id))
}

/**
 * The layout from its keys, as measured on iOS 18.3 under the Japanese locale. Kana has `あ`. A letter page is
 * QWERTY, and Romaji's has `ー` where English's has none. The number and symbol pages have no letters; their
 * `more` key reads `文字` on Romaji and `letters` on English (`数字` and `numbers` on the letter pages).
 */
export function iosLayout(keys: Key[]): IosLayout | undefined {
  const labels = new Set(keys.map(({label}) => label))
  if (labels.has('あ')) {
    return 'kana'
  }
  if (
    [...QWERTY].every(
      (letter) => labels.has(letter) || labels.has(letter.toUpperCase()),
    )
  ) {
    return labels.has('ー') ? 'romaji' : 'english'
  }
  const more = keys.find(({id}) => id === 'more')?.label
  return more === '文字' ? 'romaji' : more === 'letters' ? 'english' : undefined
}

type IosPage = 'letters' | 'uppercase' | 'numbers' | 'symbols'

function iosPage(keys: Key[]): IosPage {
  const label = (id: string) => keys.find((key) => key.id === id)?.label
  const more = label('more')
  if (more === '文字' || more === 'letters') {
    // Shift names the page it switches to.
    const shift = label('shift')
    return shift === '記号' || shift === 'symbols' ? 'numbers' : 'symbols'
  }
  return keys.some(({label}) => /^[A-Z]$/.test(label)) ? 'uppercase' : 'letters'
}

function findButton(xml: string, names: Set<string>): XmlNode | undefined {
  return parseXml(xml).find(
    (node) =>
      node.tag === 'XCUIElementTypeButton' && names.has(node.attrs.name ?? ''),
  )
}

/**
 * Tap the quick-switch tip's button if `xml` shows it, and read until it has gone. Returns the source without the
 * tip. A second tap while it is going would land on the key behind it.
 */
async function dismissTip(session: IosKeys, xml: string): Promise<string> {
  const tip = findButton(xml, TIP)
  if (!tip) {
    return xml
  }
  await session.tapAt(...center(tip))
  for (let read = 0; read < 10; read++) {
    const next = await session.source()
    if (!findButton(next, TIP)) {
      return next
    }
  }
  throw new Error(
    `iOS kept showing its keyboard switching tip after tapping ${tip.attrs.name}.`,
  )
}

/** Walk the iOS keyboard on screen through Appium, keyed by element name. */
export function iosKeyboardWalk(
  session: IosKeyboardSession,
): KeyboardWalkBackend {
  let keys: IosKey[] = []
  return {
    async read() {
      const xml = await session.source()
      const tip = findButton(xml, TIP)
      if (tip) {
        throw new Error(
          `iOS shows its keyboard switching tip (${tip.attrs.name}) over the keys, so the keys it lists are hidden.`,
        )
      }
      const grid = iosKeyboardGrid(xml)
      if (!grid.length) {
        throw new Error('iOS did not show its keyboard on the discovery page.')
      }
      keys = iosWalkableKeys(grid)
      return {
        keys,
        text: await session.fieldValue(),
        name: `${iosLayout(grid) ?? 'unknown'} ${iosPage(grid)}`,
      }
    },
    async tap(key) {
      const live = keys.find(
        ({id, label, slot}) =>
          id === key.id && label === key.label && slot === key.slot,
      )
      if (!live) {
        throw new Error(
          `iOS key ${JSON.stringify(key.label)} is not on the keyboard page last read.`,
        )
      }
      await session.tapAt(...live.center)
    },
    clear() {
      return session.clearField()
    },
    async reset() {
      await dismissTip(session, await session.source())
      // Clearing an empty field proves nothing: an already empty value cannot show that the clear has landed.
      if ((await session.fieldValue()) !== '') {
        await session.clearField()
        await clearedField(session)
      }
      // Clearing can shift the letters, so the keys are read after it has landed. From numbers or symbols `more`
      // goes to the letters, which can open shifted. Each step starts from a fresh settled read.
      for (let step = 0; ; step++) {
        const xml = await settledSource(session)
        const grid = iosKeyboardGrid(xml)
        const page = iosPage(grid)
        const key = grid.find(({id}) =>
          page === 'uppercase'
            ? id === 'shift'
            : page !== 'letters' && id === 'more',
        )
        if (!key || step === 3) {
          if (page !== 'letters' || !iosLayout(grid)) {
            throw new Error(
              `iOS did not return to the letters of a known keyboard; it shows ${describe(grid)}.`,
            )
          }
          return
        }
        await session.tapAt(...key.center)
        await changedSource(session, xml, `${key.label} on ${page}`)
      }
    },
  }
}

/** A keyboard page for messages: its layout, page and first keys, which tell unknown layouts apart. */
function describe(grid: IosKey[]): string {
  if (!grid.length) {
    return 'no keyboard'
  }
  const keys = grid
    .slice(0, 6)
    .map(({label}) => label)
    .join(' ')
  return `${iosLayout(grid) ?? 'unknown'} ${iosPage(grid)} (${keys})`
}

/** Read the field until it is empty, so a clear has landed, and fail after ten reads. */
async function clearedField(session: IosKeyboardSession): Promise<void> {
  let text = ''
  for (let read = 0; read < 10; read++) {
    text = await session.fieldValue()
    if (text === '') {
      return
    }
  }
  throw new Error(
    `iOS did not clear the field; it still shows ${JSON.stringify(text)}.`,
  )
}

/** What a read shows: the keys and whether the quick-switch tip is over them. */
function signature(xml: string): string {
  return JSON.stringify([
    pageIdentity(iosKeyboardGrid(xml)),
    findButton(xml, TIP) !== undefined,
  ])
}

/**
 * Read until two consecutive reads show the same keyboard and tip, other than `before` and not empty, and fail
 * after ten reads. A switch can take longer than two reads to land, and a second tap on one that has not landed
 * yet would move on from it or toggle it back, so this fails rather than letting the caller tap again.
 */
async function changedSource(
  session: IosKeys,
  before: string,
  tapped: string,
): Promise<string> {
  const unchanged = signature(before)
  let last: string | undefined
  for (let read = 0; read < 10; read++) {
    const xml = await session.source()
    if (
      iosKeyboardGrid(xml).length &&
      signature(xml) !== unchanged &&
      last !== undefined &&
      signature(xml) === signature(last)
    ) {
      return xml
    }
    last = xml
  }
  throw new Error(
    `iOS did not change its keyboard page after tapping ${tapped}; it showed ${describe(iosKeyboardGrid(last ?? ''))}.`,
  )
}

/** Read until two consecutive reads show the same keys and tip, and fail after five reads. */
async function settledSource(
  session: Pick<IosKeys, 'source'>,
): Promise<string> {
  const reads = [await session.source()]
  for (let read = 1; read < 5; read++) {
    const next = await session.source()
    if (signature(next) === signature(reads.at(-1)!)) {
      return next
    }
    reads.push(next)
  }
  throw new Error(
    `iOS did not settle its keyboard in ${reads.length} reads; it showed ${reads.map((xml) => describe(iosKeyboardGrid(xml))).join(', ')}.`,
  )
}

/**
 * Tap the globe until the keyboard shows the `wanted` layout. The globe moves through the `enabled` keyboards in
 * an order iOS keeps by recent use, so `enabled` taps reach every one of them with one to spare for the tap that
 * shows iOS's quick-switch tip instead. The tip is dismissed once; it showing again fails.
 */
export async function selectIosLayout(
  session: IosKeys,
  wanted: IosLayout,
  enabled: number,
): Promise<void> {
  const seen: string[] = []
  let taps = 0
  // The number of globe taps when the tip was dismissed. The tap that showed it did not switch the keyboard.
  let tipAt: number | undefined
  let xml = await settledSource(session)
  for (;;) {
    if (findButton(xml, TIP)) {
      if (tipAt !== undefined) {
        throw new Error(
          `iOS showed its keyboard switching tip again after ${taps} globe taps; it showed ${seen.join(', ')}.`,
        )
      }
      tipAt = taps
      await dismissTip(session, xml)
      xml = await settledSource(session)
    }
    const grid = iosKeyboardGrid(xml)
    const layout = iosLayout(grid)
    if (layout === wanted) {
      return
    }
    seen.push(describe(grid))
    if (taps >= enabled) {
      const tip = tipAt ? ', 1 of them under its tip' : ''
      throw new Error(
        `iOS did not show the ${wanted} keyboard after ${taps} globe taps${tip}; it showed ${seen.join(', ')}.`,
      )
    }
    const globe = findButton(xml, GLOBE)
    if (!globe) {
      throw new Error(
        `iOS has no next keyboard key to switch from ${layout ?? 'an unknown layout'} to ${wanted}.`,
      )
    }
    await session.tapAt(...center(globe))
    taps++
    // Wait for the switch (or the tip) to land, so the next tap does not skip a keyboard.
    xml = await changedSource(
      session,
      xml,
      `the globe on ${layout ?? 'unknown'} ${iosPage(grid)}`,
    )
  }
}

/** What typing through the key map needs: the walk's reads and taps, and the page's text and `beforeinput` events. */
export type IosTypingSession = IosKeys & {
  input(): Promise<TapInput>
}

/**
 * Type `text` by following the key map from the page on screen to each character's key, checking each tap typed
 * what the map says, then go back to the letters. `onTap` hears each key before its tap. A tap that types
 * something else calls `invalidate` and fails with a `StaleKeyMapError`.
 */
export async function typeIosText(
  session: IosTypingSession,
  map: KeyMap,
  text: string,
  onTap: (key: Key) => void,
  invalidate: () => void,
): Promise<void> {
  let grid = iosWalkableKeys(iosKeyboardGrid(await settledSource(session)))
  let page = pageIdentity(grid)
  async function tap(next: ClassifiedKey): Promise<string> {
    const live = grid.find(
      ({id, label, slot}) =>
        id === next.id && label === next.label && slot === next.slot,
    )
    if (!live) {
      throw new Error(
        `iOS key ${JSON.stringify(next.label)} is not on the keyboard page on screen.`,
      )
    }
    const expected =
      next.effect === 'types' ? next.typed.replaceAll('\u00a0', ' ') : ''
    const before = await session.input()
    onTap(next)
    await session.tapAt(...live.center)
    for (let read = 0; read < 10; read++) {
      const shown = pageIdentity(
        iosWalkableKeys(iosKeyboardGrid(await session.source())),
      )
      const typed = typedSince(before, await session.input())
      if (typed || (next.effect !== 'types' && shown !== page)) {
        verifyTyped(expected, typed.replaceAll('\u00a0', ' '), invalidate)
        // Typing can move the keyboard on, a capital back to the letters, so the next route starts from a settled read.
        grid = iosWalkableKeys(iosKeyboardGrid(await settledSource(session)))
        page = pageIdentity(grid)
        return page
      }
    }
    throw new Error(
      next.effect === 'types'
        ? `iOS typed nothing for the ${JSON.stringify(next.label)} tap.`
        : `iOS did not change its keyboard page after the ${JSON.stringify(next.label)} tap.`,
    )
  }
  for (const character of graphemes(text)) {
    await followKeyRoute(
      page,
      (from, tried) => routeToCharacter(map.pages, from, character, tried),
      tap,
    )
  }
  // Letters and compose steps after this one tap keys by name on the letters.
  const letters = ({name}: KeyPage) => name.endsWith(' letters')
  await followKeyRoute(
    page,
    (from, tried) => routeToPage(map.pages, from, letters, tried),
    tap,
  )
}
