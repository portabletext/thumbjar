import {adb} from '../device/adb.ts'
import {cdpEval} from '../device/cdp.ts'
import type {Device} from '../device/u2.ts'
import {sleep} from '../device/util.ts'
import {
  followKeyRoute,
  invalidateKeyMap,
  pageIdentity,
  requireCharacters,
  routeToCharacter,
  routeToPage,
  verifyTyped,
  type ClassifiedKey,
  type Key,
  type KeyMap,
  type KeyboardWalkBackend,
} from '../key-map.ts'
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
      ? [{id: inGrid ? 'symbol' : id, label, slot: 0, center}]
      : []
  })
  for (const tab of tabs) {
    keys.push({
      id: tab.selected ? 'selected-tab' : 'tab',
      label: tab.label,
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

async function press(
  device: Device,
  xml: string,
  key: AndroidKey,
  tap: (key: AndroidKey) => Promise<void>,
): Promise<void> {
  const scrolled = []
  if (key.id === 'symbol') {
    for (let attempt = 0; ; attempt++) {
      const clipped = cutOffKeys(xml).find(
        ({center}) =>
          center[0] === key.center[0] && center[1] === key.center[1],
      )
      if (!clipped) {
        break
      }
      if (attempt === 3) {
        throw new Error(`Gboard could not scroll ${key.label} into view.`)
      }
      await scrollIntoView(device, clipped)
      scrolled.push(clipped)
      xml = await device.dumpHierarchy()
      const moved = keyboardGrid(xml).find((candidate) =>
        sameKey(candidate, key),
      )
      if (!moved) {
        throw new Error(
          `Gboard lost ${key.label} while scrolling its symbol grid.`,
        )
      }
      key = moved
    }
  }
  await tap(key)
  // Use the tab's initial grid when comparing page identities after a tap.
  for (const clipped of scrolled.reverse()) {
    await scrollIntoView(device, {
      ...clipped,
      edge: clipped.edge === 'top' ? 'bottom' : 'top',
    })
  }
}

export function androidKeyboardWalk(device: Device): KeyboardWalkBackend {
  let xml: string
  let keys: AndroidKey[]
  return {
    async read() {
      for (let attempt = 0; attempt < 6; attempt++) {
        xml = await device.dumpHierarchy()
        keys = keyboardGrid(xml)
        if (keys.length) {
          const text = (await cdpEval('window.__field().value')) as string
          const name =
            keys.find(({id}) => id === 'selected-tab')?.label ??
            keys
              .filter(({id}) =>
                [
                  'key_pos_0_0',
                  'key_pos_shift',
                  'key_pos_switch_to_symbol',
                  'key_pos_back_to_prime',
                ].includes(id),
              )
              .map(({label}) => label)
              .join(' / ')
          return {
            keys: gridForMap(keys).map(({id, label, slot}) => ({
              id,
              label,
              slot,
            })),
            text,
            name:
              name ||
              keys
                .slice(0, 3)
                .map(({label}) => label)
                .join(' / '),
          }
        }
        await sleep(0.4)
      }
      throw new Error('Gboard did not show its keys on the discovery page.')
    },
    async tap(key) {
      const live = keys.find((candidate) => sameKey(candidate, key))
      if (!live) {
        throw new Error(
          `Gboard did not show ${key.label} on the discovery page.`,
        )
      }
      await press(device, xml, live, ({center}) => device.click(...center))
      await sleep(0.4)
    },
    async clear() {
      await cdpEval(`(() => {
        const field = window.__field()
        field.select()
        document.execCommand('delete')
        field.value = ''
      })()`)
    },
    async reset() {
      await adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
      await cdpEval("window.__field().blur(); window.__field().value = ''")
      const rect = (await cdpEval(FIELD_RECT)) as {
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
      await sleep(0.5)
    },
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
  return keys.filter(walkable)
}

const READ_TAP_INPUT = `(() => {
  const {text, events} = window.__state()
  return {text, events: events.filter(event => event.type === 'beforeinput').map(event => event.data)}
})()`

async function readInput() {
  return (await cdpEval(READ_TAP_INPUT)) as {
    text: string | null
    events: (string | null)[]
  }
}

export async function typeMappedText(
  device: Device,
  map: KeyMap,
  text: string,
  tap: (key: AndroidKey, typed?: string) => Promise<void>,
): Promise<void> {
  const characters = Array.from(
    new Intl.Segmenter().segment(text),
    ({segment}) => segment,
  )
  requireCharacters(map.pages, characters)
  const invalidate = () => invalidateKeyMap(map.cacheFile)
  let state = await readGrid()
  const starting = map.pages.find(({id}) => id === state.page)
  const letterFamily = (keys: Key[]) =>
    keys.find(({id}) => id === 'key_pos_switch_to_symbol')?.label
  const initialFamily = starting && letterFamily(starting.keys)

  async function readGrid(previousPage?: string) {
    for (let attempt = 0; ; attempt++) {
      const xml = await device.dumpHierarchy()
      const keys = gridForMap(keyboardGrid(xml))
      const page = pageIdentity(keys)
      if (
        attempt === 1 ||
        (page !== previousPage && map.pages.some(({id}) => id === page))
      ) {
        return {xml, keys, page}
      }
      await sleep(0.2)
    }
  }

  async function tapMapped(next: ClassifiedKey) {
    const key = state.keys.find((candidate) => sameKey(candidate, next))
    if (!key) {
      throw new Error(`Gboard did not show the mapped key ${next.label}.`)
    }
    const before = await readInput()
    await press(device, state.xml, key, (key) =>
      tap(key, next.effect === 'types' ? next.typed : undefined),
    )
    await sleep(0.4)
    const after = await readInput()
    const observed = after.events
      .slice(before.events.length)
      .filter((data) => data !== null)
    const actual = observed.length
      ? observed.join('')
      : after.text?.startsWith(before.text ?? '')
        ? after.text.slice(before.text?.length ?? 0)
        : ''
    verifyTyped(
      next.effect === 'types' ? next.typed.replaceAll('\u00a0', ' ') : '',
      actual.replaceAll('\u00a0', ' '),
      invalidate,
    )
    state = await readGrid(state.page)
    return state.page
  }

  for (const character of characters) {
    await followKeyRoute(
      state.page,
      (page, tried) => routeToCharacter(map.pages, page, character, tried),
      tapMapped,
    )
  }
  if (starting) {
    await followKeyRoute(
      state.page,
      (page, tried) =>
        routeToPage(
          map.pages,
          page,
          (end) =>
            initialFamily === undefined
              ? end.id === starting.id
              : letterFamily(end.keys) === initialFamily,
          tried,
        ),
      tapMapped,
    )
  }
}
