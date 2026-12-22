// Bring Gboard's settings to its Languages screen, whichever screen the settings activity resumes on.
//
// Screens are recognised by structure in the hierarchy dump, never by a title alone. The Languages screen
// is the one with Gboard's own Add keyboard button. The Settings root is the one with a clickable
// Languages row that has an area. The Add keyboard screen, its search with the keyboard open or hidden,
// and the layout screen are recognised by their own header and ids and left with Back. Back is sent only
// when the screen is a different recognised stage than the one the last tap or Back was sent from, so
// changes elsewhere in the dump (the status bar clock) never send another. Any other screen, including a
// search without the Add keyboard header, fails with the hierarchy it showed.

import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {adbPassthrough} from '../device/adb.ts'
import type {Device} from '../device/u2.ts'
import {sleep} from '../device/util.ts'
import {nodeBounds, parseXml, type XmlNode} from '../gboard/hierarchy.ts'
import {GBOARD} from '../gboard/subtype.ts'

// The 15 seconds the Languages and Add keyboard waits already allow, as dumps half a second apart and
// as elapsed time, since a dump takes time too.
const POLLS = 30
const POLL_SECONDS = 0.5
const DEADLINE_SECONDS = 15
const MAX_BACKS = 3

type Screen =
  | {kind: 'languages'}
  | {kind: 'settings'; x: number; y: number}
  | {kind: 'search-keyboard' | 'search' | 'add-keyboard' | 'layouts'}
  | {kind: 'unknown'}

export async function reachLanguages(
  device: Device,
  out: string,
  snap?: (name: string) => Promise<void>,
): Promise<void> {
  await adbPassthrough([
    'shell',
    'am',
    'start',
    '-n',
    `${GBOARD}/com.google.android.apps.inputmethod.latin.preference.SettingsActivity`,
  ])
  let acted: Screen['kind'] | undefined
  let backs = 0
  let snapped = false
  let reason: string | undefined
  let xml = ''
  const deadline = performance.now() + DEADLINE_SECONDS * 1_000
  // Always read the screen after a snapshot, tap or Back, even if it or the poll wait used the remaining time.
  let readResult = false
  for (
    let poll = 0;
    poll < POLLS && (readResult || performance.now() < deadline);
    poll++
  ) {
    xml = await device.dumpHierarchy()
    readResult = false
    const screen = recognise(xml)
    if (screen.kind === 'languages') {
      await snap?.('languages')
      return
    }
    // A tap or Back sent from this stage is still settling. Act again only on a different recognised stage.
    if (screen.kind !== 'unknown' && screen.kind !== acted) {
      // Only act when a later dump can still show the result.
      if (
        poll + 1 >= POLLS ||
        performance.now() + POLL_SECONDS * 1_000 >= deadline
      ) {
        reason = `stopped before ${action(screen)}, with no time left to see the result`
        break
      }
      if (screen.kind === 'settings') {
        // The snapshot takes time, so the tap waits for the dump after it, which has current coordinates.
        if (snap && !snapped) {
          snapped = true
          await snap('settings')
          readResult = true
          continue
        }
        await device.clickOnce(screen.x, screen.y)
      } else if (backs < MAX_BACKS) {
        backs++
        await adbPassthrough(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
      } else {
        break
      }
      acted = screen.kind
      readResult = true
    }
    const left = deadline - performance.now()
    if (readResult) {
      // A tap or Back can return before the next screen is drawn. Use the remaining time for the last read.
      if (left > 0) {
        await sleep(Math.min(POLL_SECONDS, left / 1_000))
      }
      continue
    }
    if (left <= POLL_SECONDS * 1_000) {
      break
    }
    await sleep(POLL_SECONDS)
  }
  reason ??= describe(recognise(xml), acted)
  writeFileSync(join(out, 'gboard-missing-languages.xml'), xml)
  await snap?.('missing-languages')
  throw new Error(
    `Gboard settings did not reach Languages: ${reason}. The last hierarchy is in gboard-missing-languages.xml.`,
  )
}

function action(screen: Screen): string {
  return screen.kind === 'settings'
    ? 'tapping the Languages row'
    : `sending Back from the ${screen.kind} screen`
}

function describe(screen: Screen, acted: Screen['kind'] | undefined): string {
  if (screen.kind === 'unknown') {
    return acted === undefined
      ? 'the screen has no Add keyboard button and no Languages row, and is not a Gboard screen setup can leave with Back'
      : `the screen after ${acted === 'settings' ? 'tapping the Languages row' : 'Back'} is not a Gboard screen setup recognises`
  }
  return screen.kind === 'settings'
    ? 'the Languages row did not open Languages'
    : `Back from the ${screen.kind} screen did not reach Languages`
}

function recognise(xml: string): Screen {
  const nodes = parseXml(xml).filter(({attrs}) => attrs.package === GBOARD)
  const has = (id: string) =>
    nodes.some(({attrs}) => attrs['resource-id'] === `${GBOARD}:id/${id}`)
  if (has('add_language_button')) {
    return {kind: 'languages'}
  }
  const row = nodes.find((node, index) => isLanguagesRow(nodes, node, index))
  if (row) {
    const [left, top, right, bottom] = nodeBounds(row)
    return {
      kind: 'settings',
      x: Math.floor((left + right) / 2),
      y: Math.floor((top + bottom) / 2),
    }
  }
  if (has('language_specific_setting_done_button')) {
    return {kind: 'layouts'}
  }
  // The search and its keyboard sit under the Add keyboard header, as in the v15.1 captures. The search is
  // either the AutoCompleteTextView or Gboard's inline EditText with the text 'Search language'. A typed
  // query replaces that text, keeps the hint and adds a Clear query button. Its resource id is obfuscated.
  const header = nodes.some(
    ({attrs}) =>
      attrs['content-desc'] === 'Add keyboard' &&
      attrs.class === 'android.widget.FrameLayout',
  )
  if (!header) {
    return {kind: 'unknown'}
  }
  const clear = nodes.some(
    ({attrs}) =>
      attrs.class === 'android.widget.ImageView' &&
      attrs['content-desc'] === 'Clear query',
  )
  const inline = nodes.some(
    ({attrs}) =>
      attrs.class === 'android.widget.EditText' &&
      (attrs.text === 'Search language' ||
        (attrs.hint === 'Search language' && clear)),
  )
  if (has('search_src_text') || inline) {
    return {kind: has('keyboard_holder') ? 'search-keyboard' : 'search'}
  }
  return nodes.some(
    ({attrs}) => attrs['content-desc'] === 'Search for a language',
  )
    ? {kind: 'add-keyboard'}
    : {kind: 'unknown'}
}

// The Settings row is a preference title inside a clickable row. A bare Languages label elsewhere is not it.
function isLanguagesRow(
  nodes: XmlNode[],
  {attrs, depth}: XmlNode,
  index: number,
): boolean {
  if (
    attrs['resource-id'] !== 'android:id/title' ||
    !/^languages$/i.test(attrs.text || attrs['content-desc'] || '') ||
    !/^\[\d+,\d+\]\[\d+,\d+\]$/.test(attrs.bounds ?? '')
  ) {
    return false
  }
  const [left, top, right, bottom] = nodeBounds({attrs} as XmlNode)
  if (right <= left || bottom <= top) {
    return false
  }
  let level = depth
  for (let at = index - 1; at >= 0 && level > 0; at--) {
    if (nodes[at]!.depth < level) {
      level = nodes[at]!.depth
      if (nodes[at]!.attrs.clickable === 'true') {
        return true
      }
    }
  }
  return false
}
