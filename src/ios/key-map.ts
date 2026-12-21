import {parseXml, type XmlNode} from '../gboard/hierarchy.ts'
import {
  finishDroppedTap,
  followKeyRoute,
  graphemes,
  KeyUnavailableError,
  pageIdentity,
  receivedKeySince,
  routeToCharacter,
  routeToPage,
  StaleKeyMapError,
  typedSince,
  verifyTyped,
  type ClassifiedKey,
  type Key,
  type KeyboardWalkBackend,
  type KeyMap,
  walkKeyboard,
  type KeyPage,
  type TapInput,
} from '../key-map.ts'
import {composes} from '../keyboard.ts'
import {mkdirSync as probeMkdir, writeFileSync as probeWrite, appendFileSync as probeAppend} from 'node:fs'
const PROBE_DIR = `${process.env.GITHUB_WORKSPACE ?? process.cwd()}/e2e/out/walk`
let probeN = 0
function probeSave(kind: string, body: string) { try { probeMkdir(PROBE_DIR, {recursive: true}); probeN++; probeWrite(`${PROBE_DIR}/${String(probeN).padStart(4, '0')}-${kind}.xml`, body) } catch {} }
function probeLog(line: string) { try { probeMkdir(PROBE_DIR, {recursive: true}); probeAppend(`${PROBE_DIR}/walk.log`, `${Date.now()} ${line}\n`) } catch {} }
import {keyboardTipButton} from './tips.ts'

/**
 * What the iOS key walk needs from an Appium XCUITest session in the native context. `source` is
 * `mobile: source` with `enabled` retained to distinguish the tip body from an editable text view. Without
 * `enabled` it measured about 56 ms against about 390 ms for `GET /source`; the cost of keeping `enabled` was not
 * measured.
 * `tapAt` taps screen points.
 * `composing` reports whether the discovery page's event log still shows an open composition.
 */
export type IosKeyboardSession = IosKeys & {
  fieldValue(): Promise<string>
  clearField(): Promise<void>
  composing(): Promise<boolean>
}

/** The keyboard alone: its native source and taps at screen points. */
export type IosKeys = {
  source(): Promise<string>
  tapAt(x: number, y: number): Promise<void>
}

export type IosLayout = 'romaji' | 'english' | 'kana'

/**
 * The keyboard a project's `keyboard` types on: its BCP-47 tag, which keys the cached map, and its layout, Romaji
 * for a keyboard that composes and English otherwise.
 */
export function iosKeyboard(keyboard: string): {
  tag: string
  layout: IosLayout
} {
  return {tag: keyboard, layout: composes(keyboard) ? 'romaji' : 'english'}
}

type IosKey = Key & {center: [number, number]}

const IPAD_CONTROLS = new Set([
  'tab',
  'caps-lock',
  'Hide keyboard',
  'キーボードを非表示',
  'Undo',
  'Redo',
])

/** Keys and buttons of the keyboard that don't type or move between the layout's pages. */
const EXCLUDED = new Set([
  'delete',
  'Return',
  '次のキーボード',
  'Next keyboard',
  'dictation',
  '絵文字',
  'Emoji',
  'emoji',
])

/** The globe. Its value names an MRU "next" keyboard and lags a tap, so it never says which layout is on screen. */
const GLOBE = new Set(['次のキーボード', 'Next keyboard'])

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

function sameRectangle(first: XmlNode, second: XmlNode): boolean {
  return ['x', 'y', 'width', 'height'].every(
    (attr) => first.attrs[attr] === second.attrs[attr],
  )
}

/**
 * The keys inside the keyboard's `UIKeyboardLayoutStar Preview` element in document order, without `Padding-*`.
 * The globe, dictation and Safari's 前へ/次へ/完了 bar are outside that element. Slots are assigned after dropping
 * iPad controls, which can move between reads of one page. On the mini, two native space nodes can occupy the
 * same rectangle. They are matched by name because only space and dictation pairs share a rectangle in recorded
 * sources, and matching by name keeps the dictation pairs.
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
  let space: XmlNode | undefined
  for (const node of nodes.slice(start + 1)) {
    if (node.depth <= depth) {
      break
    }
    const id = node.attrs.name ?? ''
    if (
      !isKeyNode(node) ||
      !id ||
      id.startsWith('Padding-') ||
      IPAD_CONTROLS.has(id)
    ) {
      continue
    }
    if (id === 'space' || id === ' ') {
      if (space && sameRectangle(space, node)) {
        continue
      }
      space = node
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

/**
 * Space is between `more` and `Return` on iPhone, or between the two `more` keys on iPad, ignoring EXCLUDED.
 * iOS relabels it in place: " " or `space` on English, depending on the language display, and on Romaji
 * `空白`, `次候補` while a composition is open, or `全角空白` or `半角空白` on the capitals, by input state. So it
 * is found by its position, never by its name. Only the grid's duplicate check goes by name.
 */
function iosSpaceKey(keys: IosKey[]): IosKey | undefined {
  const more = keys.findIndex(({id}) => id === 'more')
  const end = keys.findIndex(
    ({id}, index) => index > more && (id === 'Return' || id === 'more'),
  )
  const between =
    more < 0 || end < 0
      ? []
      : keys.slice(more + 1, end).filter(({id}) => !EXCLUDED.has(id))
  return between.length === 1 ? between[0] : undefined
}

/**
 * The keys the walk taps and a page's identity hashes. The space key is left out: its label changes on one page,
 * which would make that page look like several, and typing reads it live instead.
 */
export function iosWalkableKeys(keys: IosKey[]): IosKey[] {
  const space = iosSpaceKey(keys)
  return keys.filter((key) => key !== space && !EXCLUDED.has(key.id))
}

/**
 * What the space key types under each label it was seen to type under on iOS 18.3. `半角空白` was never seen to
 * type, and `次候補` types the next candidate.
 */
const SPACE_TYPES: Partial<Record<string, string>> = {
  ' ': ' ',
  'space': ' ',
  '空白': ' ',
  '全角空白': '\u3000',
}

/** The characters `typeIosText` types on the space key rather than through the map. */
const SPACES = new Set([' ', '\u3000'])

/**
 * Whether the space key of the project's `keyboard` can type `character`. U+0020 on every keyboard, U+3000 only on
 * one that composes, whose space key can read `全角空白`.
 */
export function iosSpaceTypes(character: string, keyboard: string): boolean {
  return character === ' ' || (character === '\u3000' && composes(keyboard))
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
 * Tap the quick-switch tip's button and read until it has gone. Returns the source without the tip.
 * A second tap while it is going would land on the key behind it.
 */
async function dismissTip(session: IosKeys, tip: XmlNode): Promise<string> {
  await session.tapAt(...center(tip))
  for (let read = 0; read < 10; read++) {
    const next = await session.source()
    if (!keyboardTipButton(next)) {
      return next
    }
  }
  throw new Error(
    `iOS kept showing its keyboard switching tip after tapping ${tip.attrs.name}.`,
  )
}

/** Walk the iOS keyboard on screen through Appium, keyed by element name. */
export function iosKeyboardWalk(raw: IosKeyboardSession): KeyboardWalkBackend {
  let keys: IosKey[] = []
  // The read the sheet was dismissed on, and how many dismissals have happened.
  let dismissedAt: number | undefined
  let dismissals = 0
  let reads = 0
  const session: IosKeyboardSession = {
    async source() {
      reads++
      const xml = await raw.source()
      probeSave('source', xml)
      const tip = keyboardTipButton(xml)
      if (!tip) {
        return xml
      }
      keys = []
      if (dismissedAt !== undefined) {
        throw new Error(
          `iOS showed its keyboard switching tip again on read ${reads} of the key-map walk, after it was dismissed on read ${dismissedAt}.`,
        )
      }
      dismissedAt = reads
      dismissals++
      return dismissTip(raw, tip)
    },
    tapAt: (x, y) => raw.tapAt(x, y),
    fieldValue: () => raw.fieldValue(),
    clearField: () => raw.clearField(),
    composing: () => raw.composing(),
  }
  return {
    async read() {
      const xml = await session.source()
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
      probeLog(`tap ${key.id} ${JSON.stringify(key.label)} slot=${key.slot} at ${live.center}`)
      await session.tapAt(...live.center)
    },
    clear() {
      return clearComposedField(session)
    },
    async reset() {
      probeLog('reset')
      await session.source()
      await clearComposedField(session)
      // Clearing can shift the letters, so the keys are read after it has landed. From numbers or symbols `more`
      // goes to the letters, which can open shifted. Each step starts from a fresh settled read.
      // On the letters, with the field empty, one `delete` returns an iPad to automatic capitals, the page the walk
      // starts on, which Shift never reaches: there `,` and `.` sit where manual Shift shows `!` and `?`.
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
          const layout = iosLayout(grid)
          if (page !== 'letters' || !layout) {
            throw new Error(
              `iOS did not return to the letters of a known keyboard; it shows ${describe(grid)}.`,
            )
          }
          const deletion = grid.find(({id}) => id === 'delete')
          if (!deletion) {
            throw new Error(`iOS shows no delete key on ${describe(grid)}.`)
          }
          if (await session.fieldValue()) {
            throw new Error(
              'The iOS field was not empty before tapping delete.',
            )
          }
          await session.tapAt(...deletion.center)
          // Two equal reads can both come before the switch lands, so unchanged letters are read ten more times
          // before they are taken as the keyboard's answer. A keyboard that does not capitalise an empty field
          // stays on letters; the delete is never tapped again.
          let landed = iosKeyboardGrid(await settledSource(session))
          for (
            let read = 0;
            read < 10 &&
            pageIdentity(iosWalkableKeys(landed)) ===
              pageIdentity(iosWalkableKeys(grid));
            read++
          ) {
            landed = iosKeyboardGrid(await session.source())
          }
          if (
            pageIdentity(iosWalkableKeys(landed)) !==
            pageIdentity(iosWalkableKeys(grid))
          ) {
            landed = iosKeyboardGrid(await settledSource(session))
          }
          if (await session.fieldValue()) {
            throw new Error('The iOS field was not empty after tapping delete.')
          }
          const after = iosPage(landed)
          if (
            iosLayout(landed) !== layout ||
            (after !== 'letters' && after !== 'uppercase')
          ) {
            throw new Error(
              `iOS expected ${layout} letters or uppercase after tapping delete; it shows ${describe(landed)}.`,
            )
          }
          return
        }
        await session.tapAt(...key.center)
        // A dismissal during the reads does not say the tap was swallowed: the switch can land after it. The reads
        // start again after the dismissal, and a page still unchanged when they end fails; the key is never tapped
        // again. The step continues from a fresh settled read.
        await changedSource(
          session,
          xml,
          `${key.label} on ${page}`,
          () => dismissals,
        )
      }
    },
  }
}

/**
 * Walk the keyboard and fail on a key that did nothing. Every key on the English and Romaji pages types or changes
 * the page, so a key that did neither had its taps swallowed, and a map with it would lack what it types.
 */

async function probeAutocap3(session: IosKeyboardSession): Promise<void> {
  const settle = async () => { for (let i = 0; i < 4; i++) await session.source() }
  let grid: IosKey[] = []
  const look = async (tag: string) => {
    const xml = await session.source()
    probeSave('p3-' + tag, xml)
    grid = iosKeyboardGrid(xml)
    const at = (slot: number) => grid.find((k) => k.slot === slot)
    probeLog(`P3 ${tag} page=${iosPage(grid)} s0=${at(0)?.label} s29=${at(29)?.label} s30=${at(30)?.label} field=${JSON.stringify(await session.fieldValue())}`)
  }
  const tapId = async (id: string, tag: string) => {
    const key = grid.find((k) => k.id === id)
    if (!key) { probeLog(`P3 no ${id} at ${tag}`); return }
    await session.tapAt(...key.center); await settle(); await look(tag)
  }
  const tapSlot = async (slot: number, tag: string) => {
    const key = grid.find((k) => k.slot === slot)
    if (!key) { probeLog(`P3 no slot ${slot} at ${tag}`); return }
    await session.tapAt(...key.center); await settle(); await look(tag)
  }
  const field = parseXml(await session.source()).find((n) => n.tag === 'XCUIElementTypeTextView' || n.tag === 'XCUIElementTypeTextField' && n.attrs.value !== undefined && !/127\.0\.0\.1/.test(n.attrs.value ?? ''))
  probeLog(`P3 field node ${field?.tag} ${field?.attrs.x},${field?.attrs.y} ${field?.attrs.width}x${field?.attrs.height}`)
  const tapField = async (tag: string) => { if (!field) { probeLog('P3 no field'); return } await session.tapAt(Number(field.attrs.x) + Number(field.attrs.width) / 2, Number(field.attrs.y) + Number(field.attrs.height) / 2); await settle(); await look(tag) }
  const restore = async (tag: string) => { await tapSlot(0, tag + '-type'); await session.clearField(); await settle(); await look(tag + '-cleared'); await tapId('delete', tag + '-delete') }
  await look('start')
  for (let n = 1; n <= 3; n++) {
    await tapId('shift', `A${n}-shift`)
    await tapId('delete', `A${n}-delete`)
    await tapId('delete', `A${n}-delete2`)
    await restore(`A${n}-restore`)
  }
  for (let n = 1; n <= 3; n++) {
    await tapId('more', `B${n}-more`)
    await tapId('more', `B${n}-more2`)
    await tapId('delete', `B${n}-delete`)
    await tapId('delete', `B${n}-delete2`)
    await restore(`B${n}-restore`)
  }
  for (let n = 1; n <= 3; n++) {
    await tapId('shift', `C${n}-shift`)
    await tapField(`C${n}-field`)
    await tapId('more', `D${n}-more`)
    await tapId('more', `D${n}-more2`)
    await tapField(`D${n}-field`)
  }
  for (let n = 1; n <= 3; n++) {
    await tapId('shift', `E${n}-shift`)
    await session.clearField(); await settle(); await look(`E${n}-clear-empty`)
    await tapId('delete', `E${n}-delete`)
    await restore(`E${n}-restore`)
  }
}

export async function walkIosKeyboard(
  session: IosKeyboardSession,
): Promise<Omit<KeyMap, 'keyboard' | 'layout'>> {
  let map
  try {
    await probeAutocap3(session)
    if (Date.now()) throw new Error('P3 probe done; walk skipped')
    map = await walkKeyboard(iosKeyboardWalk(session))
  } catch (error) {
    probeLog(`walk failed: ${error}`)
    if ((error as {detail?: unknown}).detail) { try { probeWrite(`${PROBE_DIR}/stranded.json`, JSON.stringify((error as {detail: unknown}).detail, null, 2)) } catch {} }
    throw error
  }
  for (const page of map.pages) {
    const key = page.keys.find(({effect}) => effect === 'inert')
    if (key) {
      throw new Error(
        `iOS typed nothing and stayed on ${page.name} for the ${JSON.stringify(key.label)} key, so the map would lack what it types.`,
      )
    }
  }
  return map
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

/**
 * Commit an open composition by tapping Return, then wait until the page's events show no composition open.
 * On iOS 26.2 Return reads `改行` whether or not a composition is open, so the page's events are what says
 * whether one is open and whether Return closed it. Returns whether a composition was committed.
 */
async function commitOpenComposition(
  session: IosKeys & {composing(): Promise<boolean>},
  onTap?: (key: Key) => void,
): Promise<boolean> {
  if (!(await session.composing())) {
    return false
  }
  const grid = iosKeyboardGrid(await settledSource(session))
  const ret = grid.find(({id}) => id === 'Return')
  if (!ret) {
    throw new Error(
      `iOS has an open composition and no Return key to commit it on ${describe(grid)}.`,
    )
  }
  onTap?.(ret)
  await session.tapAt(...ret.center)
  for (let read = 0; read < 10; read++) {
    if (!(await session.composing())) {
      return true
    }
  }
  throw new Error(
    `iOS kept its composition open after tapping Return; it shows ${describe(iosKeyboardGrid(await session.source()))}.`,
  )
}

/**
 * Commit an open composition with Return, then empty the field. Emptying the field alone leaves the
 * composition open: the keyboard writes it back on the next key, and space and shift type its next candidate.
 */
async function clearComposedField(session: IosKeyboardSession): Promise<void> {
  await commitOpenComposition(session)
  // Clearing an empty field proves nothing: an already empty value cannot show that the clear has landed.
  if ((await session.fieldValue()) !== '') {
    await session.clearField()
    await clearedField(session)
  }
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

/** What a read shows: the keys a page is known by and whether the quick-switch tip is over them. */
function signature(xml: string): string {
  return JSON.stringify([
    pageIdentity(iosWalkableKeys(iosKeyboardGrid(xml))),
    keyboardTipButton(xml) !== undefined,
  ])
}

/**
 * Read until two consecutive reads show the same keyboard and tip, other than `before` and not empty, and fail
 * after ten reads. A switch can take longer than two reads to land, and a second tap on one that has not landed
 * yet would move on from it or toggle it back, so this fails rather than letting the caller tap again. A switch
 * to a keyboard with the same keys fails the same way, since the keys cannot tell the two apart. When
 * `dismissed` reports a new dismissal, the read that dismissed the tip is dropped and the ten reads start again
 * from the first read after it, since the switch can land after the sheet went. If the page still shows `before`
 * when that budget ends, it fails naming the tip and never lets the caller tap again.
 */
async function changedSource(
  session: IosKeys,
  before: string,
  tapped: string,
  dismissed: () => number = () => 0,
): Promise<string> {
  const unchanged = signature(before)
  let seen = dismissed()
  let tipSeen = false
  let last: string | undefined
  let read = 0
  while (read < 10) {
    const xml = await session.source()
    if (dismissed() !== seen) {
      seen = dismissed()
      tipSeen = true
      last = undefined
      read = 0
      continue
    }
    read++
    if (
      iosKeyboardGrid(xml).length &&
      last !== undefined &&
      signature(xml) === signature(last) &&
      signature(xml) !== unchanged
    ) {
      return xml
    }
    last = xml
  }
  const shown = describe(iosKeyboardGrid(last ?? ''))
  if (tipSeen && last !== undefined && signature(last) === unchanged) {
    throw new Error(
      `iOS showed its keyboard switching tip during the reads after tapping ${tapped}, and the page did not change; it showed ${shown}.`,
    )
  }
  throw new Error(
    `iOS did not change its keyboard page after tapping ${tapped}; it showed ${shown}.`,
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
    const tip = keyboardTipButton(xml)
    if (tip) {
      if (tipAt !== undefined) {
        throw new Error(
          `iOS showed its keyboard switching tip again after ${taps} globe taps${seen.length ? `; it showed ${seen.join(', ')}` : ''}.`,
        )
      }
      tipAt = taps
      await dismissTip(session, tip)
      xml = await settledSource(session)
      continue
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

/** The walk's reads and taps, and the page's text, keydowns, `beforeinput` and composition state. */
export type IosTypingSession = IosKeys & {
  input(): Promise<TapInput>
  composing(): Promise<boolean>
}

/**
 * Type `text` by following the key map from the page on screen to each character's key, checking each tap typed
 * what the map says, then go back to the letters. `onTap` runs before each tap. An unmapped page, wrong
 * insertion or silent tap invalidates the map. A matching keydown without insertion ends typing instead:
 * the keyboard may be gone, so neither settle nor return to letters, and fail if any text remains.
 */
export async function typeIosText(
  session: IosTypingSession,
  map: KeyMap,
  text: string,
  onTap: (key: Key) => void,
  invalidate: () => void,
): Promise<void> {
  let grid: IosKey[] = []
  let page = ''
  let dropped = false
  // Typing can move the keyboard on, a capital back to the letters, so each route starts from a settled read.
  async function settle(): Promise<string> {
    const keys = iosKeyboardGrid(await settledSource(session))
    grid = iosWalkableKeys(keys)
    page = pageIdentity(grid)
    if (!map.pages.some(({id}) => id === page)) {
      invalidate()
      throw new StaleKeyMapError(
        `Key map out of date. It has no page for the keyboard on screen, ${describe(keys)}. Run thumbjar again to rebuild the map.`,
      )
    }
    return page
  }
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
    let after = before
    for (let read = 0; read < 10; read++) {
      const shown = pageIdentity(
        iosWalkableKeys(iosKeyboardGrid(await session.source())),
      )
      after = await session.input()
      const typed = typedSince(before, after)
      if (typed || (next.effect !== 'types' && shown !== page)) {
        verifyTyped(expected, typed.replaceAll('\u00a0', ' '), invalidate)
        return settle()
      }
    }
    if (next.effect === 'types') {
      if (receivedKeySince(before, after, expected)) {
        dropped = true
        return page
      }
      verifyTyped(expected, '', invalidate)
    }
    throw new Error(
      `iOS did not change its keyboard page after the ${JSON.stringify(next.label)} tap.`,
    )
  }
  /**
   * Type a space on the space key, read live. Any open composition is committed with Return first: while
   * composing, space reads `次候補` and would pick the next candidate instead of typing a space. On a label that
   * types another character, such as `半角空白` on the Romaji capitals, it goes to the letters and reads the key
   * again. Check delivery after the same ten reads as a mapped key when no insertion arrives.
   */
  async function typeSpace(character: string): Promise<void> {
    await commitOpenComposition(session, onTap)
    await settle()
    let keys = iosKeyboardGrid(await settledSource(session))
    let space = iosSpaceKey(keys)
    if (space && SPACE_TYPES[space.label] !== character) {
      await followKeyRoute(
        page,
        (from, tried) => routeToPage(map.pages, from, letters, tried),
        tap,
      )
      keys = iosKeyboardGrid(await settledSource(session))
      space = iosSpaceKey(keys)
    }
    if (!space) {
      throw new KeyUnavailableError(
        `The iOS keyboard cannot type ${JSON.stringify(character)} now: it shows no space key on ${describe(keys)}.`,
      )
    }
    if (SPACE_TYPES[space.label] !== character) {
      throw new KeyUnavailableError(
        `The iOS keyboard cannot type ${JSON.stringify(character)} now: its space key reads ${JSON.stringify(space.label)}.`,
      )
    }
    const before = await session.input()
    onTap(space)
    await session.tapAt(...space.center)
    // As a mapped key: what it typed, from the first read that shows any, else nothing after ten reads.
    let typed = ''
    let after = before
    for (let read = 0; read < 10 && !typed; read++) {
      after = await session.input()
      typed = typedSince(before, after)
    }
    if (!typed && receivedKeySince(before, after, character)) {
      dropped = true
      return
    }
    verifyTyped(character, typed.replaceAll('\u00a0', ' '), invalidate)
    await settle()
  }
  // Letters and compose steps after this one tap keys by name on the letters.
  const letters = ({name}: KeyPage) => name.endsWith(' letters')
  await settle()
  const characters = graphemes(text)
  for (const [index, character] of characters.entries()) {
    if (SPACES.has(character)) {
      await typeSpace(character)
    } else {
      await followKeyRoute(
        page,
        (from, tried) => routeToCharacter(map.pages, from, character, tried),
        tap,
      )
    }
    if (dropped) {
      return finishDroppedTap(character, characters.slice(index + 1))
    }
  }
  await followKeyRoute(
    page,
    (from, tried) => routeToPage(map.pages, from, letters, tried),
    tap,
  )
}
