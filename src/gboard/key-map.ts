import {appendFileSync, mkdtempSync} from 'node:fs'
import {join, relative} from 'node:path'
import {cdpEval} from '../device/cdp.ts'
import type {Device} from '../device/u2.ts'
import {
  DeadlineError,
  phase,
  remainingDeadlineSeconds,
  sleep,
  throwIfAborted,
  withDeadline,
  writeArtifact,
} from '../device/util.ts'
import {
  followKeyRoute,
  invalidateKeyMap,
  isKeyMapCache,
  pageIdentity,
  hasCharacter,
  KeyUnavailableError,
  StaleKeyMapError,
  readKeyMap,
  routeToCharacter,
  routeToPage,
  verifyTyped,
  walkKeyboard,
  writeKeyMap,
  type ClassifiedKey,
  type Key,
  type KeyMap,
  type KeyPage,
  type KeyboardWalkBackend,
} from '../key-map.ts'
import {avdHome} from '../setup/setup.ts'
import {FIELD_RECT} from './field.ts'
import {nodeBounds, parseXml} from './hierarchy.ts'
import {cutOffKeys, panelTabs, scrollIntoView} from './symbols.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
const PREFIX = `${GBOARD}:id/`
const EXCLUDED = new Set([
  'key_pos_del',
  'key_pos_ime_action',
  'key_pos_qwerty_globe',
  'key_pos_switch_to_next_language',
  'key_pos_undo',
  'key_pos_show_more_candidates',
  'key_pos_keyboard_switcher',
])

type AndroidKey = Key & {center: [number, number]}

export function keyboardGrid(xml: string): AndroidKey[] {
  const nodes = parseXml(xml).filter(({attrs}) => attrs.package === GBOARD)
  const panel = panelTabs(xml)
  const tabs = panel.some(({label}) => label === '一般') ? panel : []
  const symbolGrid =
    tabs.length > 0 &&
    nodes.find(({attrs}) => attrs.class === 'android.widget.GridView')
  const bounds = symbolGrid ? nodeBounds(symbolGrid) : undefined
  // Recent symbols change as keys are used. The history tab is a route to the other tabs.
  const history = tabs.some(({label, selected}) => label === '履歴' && selected)
  const keys = nodes.flatMap(({attrs, ...node}): AndroidKey[] => {
    const id = (attrs['resource-id'] ?? '').replace(PREFIX, '')
    const label = attrs['content-desc'] || attrs.text || ''
    if (!attrs.bounds) {
      return []
    }
    const [left, top, right, bottom] = nodeBounds({...node, attrs})
    const center: [number, number] = [
      Math.floor((left + right) / 2),
      Math.floor((top + bottom) / 2),
    ]
    const inGrid =
      bounds &&
      !history &&
      attrs.clickable === 'true' &&
      label &&
      left >= bounds[0] &&
      top >= bounds[1] &&
      right <= bounds[2] &&
      bottom <= bounds[3]
    const position =
      id.startsWith('key_pos_') && !id.startsWith('key_pos_header_')
    return position || inGrid
      ? [
          {
            id: inGrid ? 'symbol' : id,
            label,
            slot: 0,
            center,
            ...(inGrid ? {kind: 'cell' as const} : {}),
          },
        ]
      : []
  })
  for (const tab of tabs) {
    keys.push({
      id: tab.selected ? 'selected-tab' : 'tab',
      label: tab.label,
      kind: 'tab',
      slot: 0,
      center: tab.center,
    })
  }
  const slots = new Map<string, number>()
  for (const key of keys) {
    const slot = JSON.stringify([key.id, key.label])
    key.slot = slots.get(slot) ?? 0
    slots.set(slot, key.slot + 1)
  }
  return keys
}

function sameKey(a: Key, b: Key): boolean {
  return a.id === b.id && a.label === b.label && a.slot === b.slot
}

async function moveGrid(
  device: Device,
  xml: string,
  direction: 'up' | 'down',
  dump = () => device.dumpHierarchy(),
) {
  const grid = parseXml(xml).find(
    ({attrs}) =>
      attrs.package === GBOARD && attrs.class === 'android.widget.GridView',
  )
  if (!grid) {
    return xml
  }
  const [left, top, right, bottom] = nodeBounds(grid)
  const middle = Math.floor((top + bottom) / 2)
  const x = Math.floor((left + right) / 2)
  const distance = Math.floor((bottom - top) / 4)
  const offset = direction === 'up' ? distance : -distance
  await device.swipe(x, middle + offset, x, middle - offset, 0.4)
  const original = gridPosition(xml)
  let next = await dump()
  for (let poll = 0; poll < 2 && gridPosition(next) === original; poll++) {
    await sleep(0.15)
    next = await dump()
  }
  return next
}

function gridPosition(xml: string): string {
  return JSON.stringify(keyboardGrid(xml).filter(({id}) => id === 'symbol'))
}

async function visibleKey(
  device: Device,
  xml: string,
  key: Key,
  dump = () => device.dumpHierarchy(),
): Promise<AndroidKey> {
  let direction: 'up' | 'down' = 'up'
  for (let attempt = 0; attempt < 30; attempt++) {
    const live = keyboardGrid(xml).find((candidate) => sameKey(candidate, key))
    if (key.id !== 'symbol' && live) {
      return live
    }
    const clipped = cutOffKeys(xml)
    const cut =
      live &&
      clipped.find(
        ({center}) =>
          center[0] === live.center[0] && center[1] === live.center[1],
      )
    if (live && (key.id !== 'symbol' || !cut)) {
      return live
    }
    if (key.id !== 'symbol') {
      break
    }
    let next: string
    if (cut) {
      await scrollIntoView(device, cut)
      next = await dump()
    } else {
      next = await moveGrid(device, xml, direction, dump)
    }
    if (gridPosition(xml) === gridPosition(next)) {
      if (cut || direction === 'down') {
        break
      }
      direction = 'down'
    }
    xml = next
  }
  throw new KeyUnavailableError(
    `Gboard could not bring the mapped key ${key.label} into view.`,
  )
}

export const isRichPanelSwitch = (key: Key): boolean =>
  key.label === '記号キーボード' || key.label === '絵文字キーボード'

export function androidKeyboardWalk(
  device: Device,
  field = 'window.__field()',
  document = 'window.document',
  dump = () => device.dumpHierarchy(),
): KeyboardWalkBackend {
  let xml: string
  let keys: AndroidKey[] = []
  return {
    async read() {
      for (let attempt = 0; attempt < 6; attempt++) {
        xml = await dump()
        keys = keyboardGrid(xml)
        if (keys.length) {
          break
        }
        await sleep(0.15)
      }
      // A one-shot Shift can disappear in the hierarchy as the tap delivers
      // text. Read the field after the dump before treating that as an edge.
      const text = (await cdpEval(`${field}.value`)) as string
      if (keys.length) {
        const tab = keys.find(({id}) => id === 'selected-tab')
        return {
          keys: gridForMap(keys),
          text,
          name: keyboardPageName(keys),
          scrollable: tab !== undefined && tab.label !== '履歴',
        }
      }
      throw new Error('Gboard did not show its keys on the discovery page.')
    },
    async tap(key) {
      const {center} = await visibleKey(device, xml, key, dump)
      await device.click(...center)
    },
    async advance() {
      const next = await moveGrid(device, xml, 'up', dump)
      return gridPosition(xml) !== gridPosition(next)
    },
    matchesWanted(key, character) {
      return (
        key.kind === 'cell' &&
        key.label === (character === '§' ? '節記号' : character)
      )
    },
    async clear() {
      await cdpEval(`(() => {
        const field = ${field}
        field.select()
        ${document}.execCommand('delete')
        field.value = ''
      })()`)
    },
    async reset() {
      await restoreLetterPage(device, undefined, dump)
      await this.clear()
      // A return switch can leave an already-open letter page unchanged.
      // Restart the scratch input session to recover its initial Shift state.
      await cdpEval(`${field}.blur()`)
      // Chrome can complete an IME hide after DOM focus changes. A native
      // tap requests the IME for the new input session. The scratch iframe
      // starts at the top-left of the viewport and has no border.
      const rect = (await cdpEval(
        FIELD_RECT.replaceAll('window.__field()', field),
      )) as {
        x: number
        y: number
        devicePixelRatio: number
        screenHeight: number
        innerHeight: number
      }
      await device.click(
        Math.trunc(rect.x * rect.devicePixelRatio),
        Math.trunc(
          (rect.y + rect.screenHeight - rect.innerHeight) *
            rect.devicePixelRatio,
        ),
      )
    },
  }
}

function keyboardPageName(keys: AndroidKey[]): string {
  return (
    keys.find(({id}) => id === 'selected-tab')?.label ??
    keys
      .filter(({id}) =>
        ['key_pos_0_0', 'key_pos_shift', 'key_pos_switch_to_symbol'].includes(
          id,
        ),
      )
      .map(({label}) => label)
      .join(' / ')
  )
}

function recordSearchDumps(device: Device, out: string) {
  const directory = mkdtempSync(join(out, 'symbol-search-'))
  const log = join(out, 'key-discovery.log')
  let order = 0
  return async () => {
    const xml = await device.dumpHierarchy()
    const name = keyboardPageName(keyboardGrid(xml)) || 'unnamed'
    const filename = `${String(++order).padStart(4, '0')}-${name.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 100)}`
    const base = join(directory, filename)
    writeArtifact(`${base}.xml`, xml)
    const labels = parseXml(xml)
      .filter(({attrs}) => attrs.package === GBOARD)
      .flatMap(({attrs}) => [attrs['content-desc'], attrs.text].filter(Boolean))
    appendFileSync(
      log,
      `${relative(out, base)} ${JSON.stringify(name)} ${JSON.stringify(labels)}\n`,
    )
    try {
      await device.screenshot(base)
    } catch (error) {
      throwIfAborted()
      phase(`symbol search screenshot failed for ${filename}: ${String(error)}`)
    }
    return xml
  }
}

function walkable({id, label}: Key): boolean {
  return (
    !EXCLUDED.has(id) &&
    (label === 'Digit keyboard' ||
      label === 'Symbol keyboard' ||
      !id.startsWith('key_pos_non_prime_category_') ||
      id === 'key_pos_non_prime_category_7' ||
      id === 'key_pos_non_prime_category_2')
  )
}

export function gridForMap(keys: AndroidKey[]): AndroidKey[] {
  return keys
    .filter(walkable)
    .sort(
      (a, b) =>
        Number(b.id === 'key_pos_back_to_prime') -
        Number(a.id === 'key_pos_back_to_prime'),
    )
}

/**
 * Leave symbol layouts through Gboard's own switches. Android Back can reach
 * Chrome if the IME has hidden, sending the entire activity to the background.
 */
export async function restoreLetterPage(
  device: Device,
  first?: string,
  dump = () => device.dumpHierarchy(),
): Promise<string> {
  let previous: string | undefined
  let lastSwitch: string | undefined
  for (let poll = 0; poll < 12; poll++) {
    const xml = (poll === 0 && first) || (await dump())
    const keys = keyboardGrid(xml)
    const page = pageIdentity(keys)
    const back = keys.find(
      ({id, label}) =>
        id === 'key_pos_back_to_prime' ||
        (id === 'key_pos_switch_hiragana_alphabet' &&
          (label === '数字キーボード' || label === 'かな入力キーボード')),
    )
    if (
      !back &&
      ((poll === 0 && first) || (keys.length && page === previous))
    ) {
      return xml
    }
    if (back && page === previous && lastSwitch !== page) {
      await device.click(...back.center)
      lastSwitch = page
    }
    previous = page
    await sleep(0.15)
  }
  throw new Error('Gboard did not return to the letters page.')
}

const READ_TAP_INPUT = `(() => {
  const {text, events} = window.__state()
  return {text, events: events.filter(event => event.type === 'beforeinput').map(({inputType, data}) => ({inputType, data}))}
})()`

type TapInput = {
  text: string | null
  events: {inputType: string; data: string | null}[]
}

async function readInput(): Promise<TapInput> {
  return (await cdpEval(READ_TAP_INPUT)) as TapInput
}

function typedSince(before: TapInput, after: TapInput): string {
  // Read what Gboard sent before the editor could replace or cancel it.
  const event = after.events
    .slice(before.events.length)
    .findLast(({data}) => data)
  const previous = before.events.at(-1)
  if (event?.data) {
    if (
      event.inputType === 'insertCompositionText' &&
      previous?.inputType === 'insertCompositionText' &&
      event.data.startsWith(previous.data ?? '')
    ) {
      return event.data.slice(previous.data?.length ?? 0)
    }
    return event.data
  }

  const oldText = before.text ?? ''
  const newText = after.text ?? ''
  let start = 0
  while (start < oldText.length && oldText[start] === newText[start]) {
    start++
  }
  let oldEnd = oldText.length
  let newEnd = newText.length
  while (
    oldEnd > start &&
    newEnd > start &&
    oldText[oldEnd - 1] === newText[newEnd - 1]
  ) {
    oldEnd--
    newEnd--
  }
  return newText.slice(start, newEnd)
}

const SEARCH_SECONDS = 90
const SEARCH_LABEL = 'Gboard symbol search'
const AFTER_SEARCH_SECONDS = 30

function graphemes(text: string): string[] {
  return Array.from(new Intl.Segmenter().segment(text), ({segment}) => segment)
}

function mapCache(map: KeyMap): string | undefined {
  return map.cacheFile && isKeyMapCache(map.cacheFile, avdHome())
    ? map.cacheFile
    : undefined
}

export function refreshKeyMap(map: KeyMap, out: string): void {
  const cacheFile = mapCache(map)
  const latest = readKeyMap(cacheFile ?? join(out, 'thumbjar-keys.json'))
  if (latest?.keyboard === map.keyboard && latest.layout === map.layout) {
    Object.assign(map, latest)
  } else if (cacheFile) {
    throw new StaleKeyMapError(
      'Gboard key map out of date, run thumbjar again.',
    )
  }
}

export async function prepareMappedText(
  device: Device,
  map: KeyMap,
  texts: string[],
  out: string,
): Promise<void> {
  const cacheFile = mapCache(map)
  const artifact = join(out, 'thumbjar-keys.json')
  const wanted = [...new Set(texts.flatMap(graphemes))]
  const missing = () =>
    wanted.find((character) => !hasCharacter(map.pages, character))
  const persist = () => {
    if (cacheFile) {
      writeKeyMap(cacheFile, map)
    }
    writeKeyMap(artifact, map)
  }

  if (!map.panelComplete && missing() !== undefined) {
    const frame = "document.getElementById('thumbjar-key-discovery')"
    let visited: string[] = []
    const seconds = Math.max(
      0,
      Math.min(
        SEARCH_SECONDS,
        Math.floor(remainingDeadlineSeconds() - AFTER_SEARCH_SECONDS),
      ),
    )
    const timeout = () =>
      new KeyUnavailableError(
        `Gboard search for ${JSON.stringify(missing() ?? wanted.join(''))} timed out after ${seconds}s. Pages searched: ${visited.filter(Boolean).join(', ') || 'none'}. Run thumbjar again to continue the search.`,
      )
    if (!seconds) {
      throw timeout()
    }
    const cleanup = () =>
      cdpEval(
        `window.__field().focus({preventScroll: true}); ${frame}?.remove()`,
        false,
      )
    try {
      await withDeadline(SEARCH_LABEL, seconds, async () => {
        await cdpEval(`(() => {
          const frame = document.createElement('iframe')
          frame.id = 'thumbjar-key-discovery'
          frame.style = 'position:fixed;top:0;left:0;width:95vw;height:40vh;opacity:0;z-index:2147483647;border:0'
          document.body.append(frame)
          const doc = frame.contentDocument
          const scratch = doc.createElement('textarea')
          scratch.style = 'width:90%;height:25vh'
          doc.body.append(scratch)
          scratch.focus({preventScroll: true})
        })()`)
        Object.assign(
          map,
          await walkKeyboard(
            androidKeyboardWalk(
              device,
              `${frame}.contentDocument.querySelector('textarea')`,
              `${frame}.contentDocument`,
              map.keyboard === 'ja'
                ? recordSearchDumps(device, out)
                : undefined,
            ),
            {
              known: map.pages,
              wanted,
              defer: ({label}) => label === '絵文字キーボード',
              pause: () => sleep(0.15),
              savePartial: (pages, searched) => {
                map.pages = pages
                delete map.panelComplete
                visited = searched
                persist()
              },
            },
          ),
        )
        persist()
      })
    } catch (error) {
      throwIfAborted()
      // Scratch cleanup uses the attempt signal after the search signal expires.
      await cleanup().catch(() => {})
      if (
        error instanceof DeadlineError &&
        error.message === `${SEARCH_LABEL} timed out after ${seconds}s`
      ) {
        throw timeout()
      }
      throw error
    }
    await cleanup()
  }
  const unavailable = missing()
  if (unavailable !== undefined) {
    throw new KeyUnavailableError(
      `Gboard has no key for ${JSON.stringify(unavailable)}.`,
    )
  }
}

export async function typeMappedText(
  device: Device,
  map: KeyMap,
  text: string,
  tap: (key: AndroidKey, typed?: string) => Promise<void>,
  out: string,
): Promise<void> {
  const characters = graphemes(text)
  const directory = avdHome()
  const cacheFile = mapCache(map)
  const artifact = join(out, 'thumbjar-keys.json')
  const invalidate = () => {
    invalidateKeyMap(cacheFile, directory)
    map.pages = []
    map.panelComplete = false
    writeKeyMap(artifact, map)
  }
  let state = await readGrid()

  const isLetters = (keys: Key[]) =>
    keys.some(({id, label}) =>
      map.keyboard === 'ja'
        ? id === 'key_pos_switch_to_symbol' &&
          label === 'アルファベット入力キーボード'
        : id === 'key_pos_0_0' && /^[qQ]$/.test(label),
    )

  async function readGrid() {
    let previous: string | undefined
    for (let attempt = 0; attempt < 6; attempt++) {
      const xml = await device.dumpHierarchy()
      const keys = gridForMap(keyboardGrid(xml))
      const page = pageIdentity(keys)
      if (keys.length && previous === page) {
        return {xml, keys, page}
      }
      previous = page
      await sleep(0.15)
    }
    throw new Error('Gboard did not settle on a keyboard page.')
  }

  async function tapMapped(next: ClassifiedKey) {
    const before = await readInput()
    const source = state.page
    const expected =
      next.effect === 'types' ? next.typed.replaceAll('\u00a0', ' ') : ''
    for (let attempt = 0; attempt < 2; attempt++) {
      const key = await visibleKey(device, state.xml, next)
      await tap(key, next.effect === 'types' ? next.typed : undefined)
      for (let poll = 0; poll < 4; poll++) {
        state = await readGrid()
        const after = await readInput()
        const actual = typedSince(before, after)
        if (actual || (next.effect !== 'types' && state.page !== source)) {
          const typed = actual.replaceAll('\u00a0', ' ')
          if (typed !== expected) {
            state = await readGrid()
            // An automatic Shift can land between a stable dump and the tap.
            const switchedCase =
              /^[a-z]$/i.test(expected) &&
              typed.toLowerCase() === expected.toLowerCase() &&
              map.pages.some(({keys}) =>
                keys.some(
                  (other) =>
                    other.id === next.id &&
                    other.effect === 'types' &&
                    other.typed === typed,
                ),
              )
            if (switchedCase) {
              throw new Error(
                `Gboard changed Shift while typing ${JSON.stringify(expected)}.`,
              )
            }
          }
          verifyTyped(expected, typed, invalidate)
          return state.page
        }
      }
      if (state.page !== source) {
        break
      }
    }
    state = await readGrid()
    verifyTyped(expected, '', invalidate)
    return state.page
  }

  function pagesWithLivePanel(pages: KeyPage[]): KeyPage[] {
    const selected = state.keys.find(({id}) => id === 'selected-tab')
    if (!selected) {
      return pages
    }
    const mapped = pages.find(({id}) => id === state.page)
    const keys = [...(mapped?.keys ?? [])]
    for (const key of state.keys) {
      if (keys.some((known) => sameKey(key, known))) {
        continue
      }
      if (key.id === 'tab') {
        const tab = pages.find((page) => page.name === key.label)
        if (tab) {
          keys.push({...key, effect: 'edge', to: [tab.id]})
        }
      }
      if (key.id === 'key_pos_back_to_prime') {
        const back = pages
          .flatMap((page) => page.keys)
          .find((known) => known.effect === 'edge' && sameKey(key, known))
        if (back) {
          keys.push(back)
        }
      }
    }
    return [
      ...pages.filter(({id}) => id !== state.page),
      {id: state.page, name: selected.label, keys},
    ]
  }

  const recoveryPages = map.pages
  try {
    for (const character of characters) {
      await followKeyRoute(
        state.page,
        (page, tried) =>
          routeToCharacter(
            pagesWithLivePanel(map.pages),
            page,
            character,
            tried,
          ),
        tapMapped,
      )
    }
  } catch (error) {
    await restoreLetters(true).catch(() => {})
    throw error
  }
  await restoreLetters()

  async function restoreLetters(refresh = false) {
    if (refresh) {
      state = await readGrid()
    }
    if (isLetters(state.keys)) {
      return
    }
    const pages = map.pages.length ? map.pages : recoveryPages
    await followKeyRoute(
      state.page,
      (page, tried) =>
        routeToPage(
          pagesWithLivePanel(pages),
          page,
          (end) => isLetters(end.keys),
          tried,
        ),
      tapMapped,
    )
    if (!isLetters(state.keys)) {
      await restoreLetterPage(device)
    }
  }
}
