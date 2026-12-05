// thumbjar-test-count: 3
// Throwaway probe, branch probe/russian-generic only. Can Gboard drive a non-composing language with no
// language-specific data? Everything below is derived from the locale tag `PROBE_LOCALE` (default `ru-RU`), Gboard's
// resource ids, and what the page receives. `thumbjar-test-count: 3` above only widens `thumbjar run`'s cap.
//
// Artifacts in out/probe-<locale>/: NN-<name>.xml + .jpg for every screen, <page>.keys.json for every keyboard page,
// dumpsys-*.txt, findings.json. Keyboard pages are found live: each page is fingerprinted by its key ids and descs,
// and the walk learns which switch key leads from which page to which, checking where every tap actually lands.

import {mkdirSync, writeFileSync} from 'node:fs'
import {inject, test} from 'vitest'
import {adb, adbOutput} from '../../src/device/adb.ts'
import {cdpEval} from '../../src/device/cdp.ts'
import {pagePort, pageUrl} from '../../src/device/page-url.ts'
import {Device} from '../../src/device/u2.ts'
import {phase, sleep} from '../../src/device/util.ts'
import {nodeBounds, parseXml} from '../../src/gboard/hierarchy.ts'
import {openKeyboard} from '../../src/gboard/typing.ts'

const LOCALE = process.env.PROBE_LOCALE ?? 'ru-RU'
const LANGUAGE = new Intl.Locale(LOCALE).language
const TARGET = process.env.PROBE_TEXT ?? 'Привет, мир! 123'
// The names the settings list can show, all from the tag alone: the bare language, then the full tag as a fallback.
const ENGLISH_NAME = new Intl.DisplayNames('en', {type: 'language'}).of(
  LANGUAGE,
)!
const NATIVE_NAME = new Intl.DisplayNames(LANGUAGE, {type: 'language'}).of(
  LANGUAGE,
)!
const FULL_NAMES = [
  new Intl.DisplayNames('en', {type: 'language'}).of(LOCALE)!,
  new Intl.DisplayNames(LANGUAGE, {type: 'language'}).of(LOCALE)!,
]
const GBOARD = 'com.google.android.inputmethod.latin'
const ID = `${GBOARD}:id/`
const out = `${inject('thumbjarOutDir') ?? 'out'}/probe-${LOCALE}`
mkdirSync(out, {recursive: true})

const findings: Record<string, unknown> = {
  locale: LOCALE,
  englishName: ENGLISH_NAME,
  nativeName: NATIVE_NAME,
  target: TARGET,
}
const save = () =>
  writeFileSync(`${out}/findings.json`, JSON.stringify(findings, null, 2))

let step = 0
let device: Device

async function snap(name: string): Promise<string> {
  step += 1
  const base = `${out}/${String(step).padStart(2, '0')}-${name}`
  const xml = await device.dumpHierarchy()
  writeFileSync(`${base}.xml`, xml)
  try {
    await device.screenshot(base)
  } catch (error) {
    phase(`PROBE screenshot ${name} failed: ${String(error)}`)
  }
  phase(`PROBE snap ${base}`)
  return xml
}

async function dumpsys(name: string): Promise<string> {
  const text = await adbOutput(['shell', 'dumpsys', 'input_method'])
  writeFileSync(`${out}/dumpsys-${name}.txt`, text)
  const settings = await Promise.all(
    [
      'default_input_method',
      'selected_input_method_subtype',
      'enabled_input_methods',
    ].map(
      async (key) =>
        `${key}=${(await adbOutput(['shell', 'settings', 'get', 'secure', key])).trim()}`,
    ),
  )
  const imeList = await adbOutput(['shell', 'ime', 'list', '-a'])
  writeFileSync(
    `${out}/settings-${name}.txt`,
    `${settings.join('\n')}\n\n# ime list -a\n${imeList}`,
  )
  const lines = text
    .split(/\r?\n/)
    .filter((line) => /subtype/i.test(line))
    .map((line) => line.trim())
  phase(`PROBE dumpsys ${name}: ${lines.length} subtype lines`)
  return text
}

type KeyNode = {
  id: string
  desc: string
  text: string
  center: [number, number]
}

function gboardNodes(xml: string): KeyNode[] {
  return parseXml(xml)
    .filter((node) => node.tag === 'node' && node.attrs.package === GBOARD)
    .map((node) => {
      const [left, top, right, bottom] = nodeBounds(node)
      return {
        id: (node.attrs['resource-id'] ?? '').replace(ID, ''),
        desc: node.attrs['content-desc'] ?? '',
        text: node.attrs.text ?? '',
        center: [
          Math.floor((left + right) / 2),
          Math.floor((top + bottom) / 2),
        ] as [number, number],
      }
    })
    .filter((node) => node.id.startsWith('key_pos_'))
}

const graphemes = (text: string) => [
  ...new Intl.Segmenter(LOCALE, {granularity: 'grapheme'}).segment(text),
]

// Keys that type: the grid and the bottom-row symbol keys. Control keys are found by their own ids.
const TYPING_ID = /^key_pos_(\d+_\d+|bottom_symbol_\d+|non_prime_symbol_\d+)$/
const NEXT_LANGUAGE_IDS = [
  'key_pos_switch_to_next_language',
  'key_pos_qwerty_globe',
]

async function keyboard(): Promise<KeyNode[]> {
  // A layout change redraws for a moment; a dump without the space key is mid-redraw.
  let nodes: KeyNode[] = []
  for (let attempt = 0; attempt < 6; attempt++) {
    nodes = gboardNodes(await device.dumpHierarchy())
    if (nodes.some((node) => node.id === 'key_pos_space')) {
      return nodes
    }
    await sleep(0.5)
  }
  return nodes
}

async function fieldText(): Promise<string> {
  const state = (await cdpEval('window.__state()')) as {text: string | null}
  return (state.text ?? '').replaceAll(' ', ' ')
}

// Keys that change page. `shift` on letters toggles case, on symbols it shows more symbols.
const SWITCH_ID =
  /^key_pos_(switch_to_symbol|shift|back_to_prime|non_prime_category_\d+)$/
const CONTROL_IDS = new Set([
  'key_pos_del',
  'key_pos_ime_action',
  ...NEXT_LANGUAGE_IDS,
])
const isTyping = (node: KeyNode) =>
  !SWITCH_ID.test(node.id) &&
  !CONTROL_IDS.has(node.id) &&
  !node.id.startsWith('key_pos_header_')
const isNamed = (node: KeyNode) =>
  isTyping(node) && graphemes(node.desc).length !== 1

// Header keys come and go with the suggestion strip, so they are not part of a page.
const fingerprint = (nodes: KeyNode[]) =>
  nodes
    .filter((node) => !node.id.startsWith('key_pos_header_'))
    .map((node) => `${node.id}=${node.desc}`)
    .sort()
    .join('|')

// What the walk has seen: every page by fingerprint, and the page each switch key led to from it.
const pageNodes = new Map<string, KeyNode[]>()
const pageName = new Map<string, string>()
const edges = new Map<string, Map<string, string>>()

async function remember(nodes: KeyNode[], via: string): Promise<string> {
  const fp = fingerprint(nodes)
  if (!pageNodes.has(fp)) {
    const name = `p${pageNodes.size}-${slug(via)}`
    pageNodes.set(fp, nodes)
    pageName.set(fp, name)
    edges.set(fp, new Map())
    writeFileSync(`${out}/${name}.keys.json`, JSON.stringify(nodes, null, 2))
    await snap(`page-${name}`)
  }
  return fp
}

async function goHome(): Promise<void> {
  for (let tap = 0; tap < 4; tap++) {
    const nodes = await keyboard()
    if (nodes.some((node) => node.id === 'key_pos_switch_to_symbol')) {
      return
    }
    const back = nodes.find(
      (node) =>
        node.id === 'key_pos_back_to_prime' ||
        node.id === 'key_pos_non_prime_category_0',
    )
    if (!back) {
      return
    }
    await device.click(...back.center)
    await sleep(0.8)
  }
}

// The first switch key to tap from `from`: towards the nearest known page `want` accepts, else towards the nearest
// page with a switch key not yet tried. Undefined when the known graph has neither.
function plan(
  from: string,
  want: (nodes: KeyNode[]) => unknown,
): string | undefined {
  const untried = (fp: string) =>
    pageNodes
      .get(fp)!
      .find((node) => SWITCH_ID.test(node.id) && !edges.get(fp)!.has(node.id))
  const parent = new Map<string, [string, string] | null>([[from, null]])
  const firstStep = (fp: string) => {
    let at = fp
    for (;;) {
      const [prev, id] = parent.get(at)!
      if (prev === from) {
        return id
      }
      at = prev
    }
  }
  const queue = [from]
  let nearestUntried: string | undefined
  while (queue.length) {
    const fp = queue.shift()!
    if (fp !== from && want(pageNodes.get(fp)!)) {
      return firstStep(fp)
    }
    if (nearestUntried === undefined && untried(fp)) {
      nearestUntried = fp
    }
    for (const [id, to] of edges.get(fp)!) {
      if (!parent.has(to)) {
        parent.set(to, [fp, id])
        queue.push(to)
      }
    }
  }
  if (nearestUntried === undefined) {
    return undefined
  }
  return nearestUntried === from ? untried(from)!.id : firstStep(nearestUntried)
}

// Walk the keyboard until `want` picks a key on the live page. Every tap is checked against the page it lands on,
// so a wrong guess only costs a re-plan. With a `want` that never matches, this maps every reachable page.
async function seek(
  want: (nodes: KeyNode[]) => KeyNode | undefined,
  maxTaps = 60,
): Promise<{node: KeyNode; page: string} | undefined> {
  let nodes = await keyboard()
  let fp = await remember(nodes, 'start')
  let wentHome = false
  for (let taps = 0; taps < maxTaps; taps++) {
    const node = want(nodes)
    if (node) {
      return {node, page: pageName.get(fp)!}
    }
    const id = plan(fp, want)
    const key = id && nodes.find((candidate) => candidate.id === id)
    if (!key) {
      if (wentHome) {
        return undefined
      }
      await goHome()
      wentHome = true
      nodes = await keyboard()
      fp = await remember(nodes, 'home')
      continue
    }
    wentHome = false
    await device.click(...key.center)
    await sleep(0.8)
    nodes = await keyboard()
    const to = await remember(nodes, key.desc || key.id)
    edges.get(fp)!.set(key.id, to)
    fp = to
  }
  return undefined
}

test(`Probe: add ${LOCALE} through Gboard settings by its Intl name`, async () => {
  device = await Device.connect()
  findings.dumpsysInitial = subtypeLines(await dumpsys('00-initial'))
  const enabledBefore = await enabledSubtypes()
  await adb([
    'shell',
    'am',
    'start',
    '-n',
    `${GBOARD}/com.google.android.apps.inputmethod.latin.preference.SettingsActivity`,
  ])
  await device.find({textMatches: '(?i)^Languages$'}).wait(15)
  await snap('settings')
  await device.find({textMatches: '(?i)^Languages$'}).click()
  await sleep(1.5)
  await snap('languages')
  await device.find({textMatches: '(?i)^Add keyboard$'}).click()
  await sleep(1.5)
  await snap('add-keyboard')
  // The two search UIs `setup-ja.ts` handles.
  const inline = device.find({
    className: 'android.widget.EditText',
    text: 'Search language',
  })
  if (await inline.exists()) {
    await inline.click()
  } else {
    await device.find({description: 'Search for a language'}).click()
    await device.find({resourceId: `${GBOARD}:id/search_src_text`}).wait(8)
    await device.find({resourceId: `${GBOARD}:id/search_src_text`}).click()
  }
  // `input text` takes ASCII only, which an English display name is for most tags.
  await adb(['shell', 'input', 'text', ENGLISH_NAME.replaceAll(' ', '%s')])
  await device.find({resourceId: 'android:id/title'}).wait(5)
  await sleep(1)
  let rows = searchRows(await snap('search-typed'))
  if (!rows.some((row) => rank(row.text) >= 0)) {
    // The IME may cover the list; hide it and look again.
    await adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
    await sleep(1)
    rows = searchRows(await snap('search-after-back'))
  }
  findings.searchRows = rows.map((row) => row.text)
  // The bare language first (`Russian` / `русский`), else the full tag's name (`русский (Россия)`), never another region.
  const row = rows
    .filter((candidate) => rank(candidate.text) >= 0)
    .sort((x, y) => rank(x.text) - rank(y.text))[0]
  if (!row) {
    throw new Error(
      `no search row named ${[ENGLISH_NAME, NATIVE_NAME, ...FULL_NAMES].join(' / ')} in ${JSON.stringify(findings.searchRows)}`,
    )
  }
  findings.searchRow = row.text
  save()
  phase(`PROBE search row ${JSON.stringify(row.text)}`)
  await device.click(...row.center)
  await sleep(2)
  const layoutsXml = await snap('layouts')
  // Each layout is a clickable tile named by its content-desc; the preselected one is the default, which stays.
  findings.layouts = parseXml(layoutsXml)
    .filter(
      (node) =>
        node.attrs.package === GBOARD &&
        node.attrs.clickable === 'true' &&
        node.attrs['content-desc'] &&
        node.attrs['content-desc'] !== 'Navigate up',
    )
    .map((node) => ({
      name: node.attrs['content-desc'],
      selected: node.attrs.selected === 'true',
    }))
  save()
  const done = device.find({textMatches: '(?i)^(Done|Add)$'})
  await done.wait(10)
  await done.click()
  await sleep(2)
  await snap('after-done')
  findings.dumpsysAfterAdd = subtypeLines(await dumpsys('01-after-add'))
  // Done enables the subtype; it may or may not also select it. Check what it enabled, and what is selected.
  const enabledAfter = await enabledSubtypes()
  const added = await Promise.all(
    enabledAfter
      .filter((hash) => !enabledBefore.includes(hash))
      .map(async (hash) => ({hash, tag: await subtypeTag(hash)})),
  )
  const selected = await selectedSubtype()
  findings.addedSubtypes = added
  findings.selectedAfterAdd = selected
  save()
  phase(
    `PROBE added ${JSON.stringify(added)}, selected ${JSON.stringify(selected)}`,
  )
  const target = added.find((subtype) => subtype.tag === LOCALE)
  if (!target && selected.tag !== LOCALE) {
    throw new Error(
      `added ${JSON.stringify(added)} and selected ${JSON.stringify(selected)}, none is ${LOCALE}`,
    )
  }
  if (added.some((subtype) => subtype.tag !== LOCALE)) {
    throw new Error(
      `also added ${JSON.stringify(added)}, wanted only ${LOCALE}`,
    )
  }
  await adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
}, 600_000)

test(`Probe: switch to ${LOCALE} by resource id and map every page`, async () => {
  device = await openKeyboard(
    'probe',
    {url: pageUrl(inject('thumbjar')!.page, pagePort()), out},
    () => Device.connect(),
    {},
  )
  await snap('keyboard-opened')
  findings.dumpsysBeforeSwitch = subtypeLines(await dumpsys('02-before-switch'))
  const switches: unknown[] = []
  for (let attempt = 0; attempt < 6; attempt++) {
    const sys = await dumpsys(`03-switch-${attempt}`)
    const active = activeLocaleLines(sys)
    const nodes = await keyboard()
    const cyrillicish = nodes.filter(
      (node) =>
        TYPING_ID.test(node.id) &&
        /\p{L}/u.test(node.desc) &&
        !/[a-z]/i.test(node.desc),
    ).length
    switches.push({attempt, active, nonLatinLetterKeys: cyrillicish})
    const selected = await selectedSubtype()
    switches.push({selected})
    if (selected.tag === LOCALE) {
      break
    }
    // A "new language" banner covers the keyboard after an install; close it by its close button.
    const banner = parseXml(await device.dumpHierarchy()).find(
      (node) =>
        node.attrs.package === GBOARD &&
        /close/i.test(node.attrs['content-desc'] ?? '') &&
        !(node.attrs['resource-id'] ?? '').includes('key_pos_'),
    )
    if (banner) {
      switches.push({
        closed: banner.attrs['content-desc'],
        id: banner.attrs['resource-id'],
      })
      const [l, t, r, b] = nodeBounds(banner)
      await device.click(Math.floor((l + r) / 2), Math.floor((t + b) / 2))
      await sleep(1)
      continue
    }
    const key = nodes.find((node) => NEXT_LANGUAGE_IDS.includes(node.id))
    switches.push({tapped: key})
    if (!key) {
      break
    }
    await snap(`switch-${attempt}`)
    await device.click(...key.center)
    await sleep(1.5)
  }
  findings.switches = switches
  findings.dumpsysAfterSwitch = subtypeLines(await dumpsys('04-after-switch'))
  findings.selectedAfterSwitch = await selectedSubtype()
  save()
  if (
    (findings.selectedAfterSwitch as {tag: string | undefined}).tag !== LOCALE
  ) {
    throw new Error(
      `selected subtype is ${JSON.stringify(findings.selectedAfterSwitch)} after switching, wanted ${LOCALE}`,
    )
  }

  // Every reachable page: a search that never matches walks until no switch key is left untried.
  await goHome()
  await seek(() => undefined, 80)
  await goHome()
  findings.pages = Object.fromEntries(
    [...pageNodes].map(([fp, nodes]) => [
      pageName.get(fp)!,
      {
        leadsTo: Object.fromEntries(
          [...edges.get(fp)!].map(([id, to]) => [id, pageName.get(to)]),
        ),
        controls: nodes
          .filter((node) => !isTyping(node))
          .map((node) => `${node.id}=${node.desc || node.text}`),
        typing: nodes
          .filter((node) => isTyping(node) && !isNamed(node))
          .map((node) => node.desc || node.text),
        // Typing keys whose content-desc is not one grapheme: a spoken name, or none.
        named: nodes
          .filter((node) => isNamed(node))
          .map(
            (node) =>
              `${node.id}=${JSON.stringify(node.desc)} text=${JSON.stringify(node.text)}`,
          ),
      },
    ]),
  )
  save()
}, 600_000)

test(`Probe: learn named keys by tapping, then type ${JSON.stringify(TARGET)}`, async () => {
  // The page and Gboard are still up from the previous test.
  const learned: Array<{
    page: string
    id: string
    desc: string
    typed: string
  }> = []
  const seen = new Set<string>()
  for (const [fp, nodes] of [...pageNodes]) {
    for (const key of nodes.filter((node) => isNamed(node))) {
      const tag = `${key.id}=${key.desc}`
      if (seen.has(tag)) {
        continue
      }
      seen.add(tag)
      await cdpEval("window.__action('load', '')")
      // Any page with this key will do: the letters page's autocap state alone changes its fingerprint.
      const found = await seek((live) =>
        live.find((node) => node.id === key.id && node.desc === key.desc),
      )
      if (!found) {
        learned.push({
          page: pageName.get(fp)!,
          id: key.id,
          desc: key.desc,
          typed: '!unreachable',
        })
        continue
      }
      await device.click(...found.node.center)
      await sleep(0.7)
      const typed = await fieldText()
      learned.push({page: found.page, id: key.id, desc: key.desc, typed})
      save()
    }
  }
  await cdpEval("window.__action('load', '')")
  findings.learned = learned
  // The same desc on two pages may type the same thing; that is fine, the first wins below.
  const typedBy = new Map<string, string>()
  for (const entry of learned) {
    if (graphemes(entry.typed).length === 1 && !typedBy.has(entry.typed)) {
      typedBy.set(entry.typed, entry.desc)
    }
  }
  findings.namedKeys = Object.fromEntries(
    learned.map((entry) => [entry.desc, entry.typed]),
  )
  save()

  await goHome()
  await cdpEval("window.__action('load', '')")
  const typedChars: unknown[] = []
  for (const char of graphemes(TARGET).map((segment) => segment.segment)) {
    const name = typedBy.get(char)
    // The digit pad's key_pos_space types 0, so a space key is only one whose desc is a name.
    const found = await seek((nodes) =>
      nodes.find(
        (node) =>
          isTyping(node) &&
          (node.desc === char ||
            (name !== undefined && node.desc === name) ||
            (char === ' ' &&
              name === undefined &&
              node.id === 'key_pos_space' &&
              isNamed(node))),
      ),
    )
    if (!found) {
      typedChars.push({char, missing: true})
      findings.typed = typedChars
      save()
      continue
    }
    await device.click(...found.node.center)
    await sleep(0.6)
    typedChars.push({
      char,
      page: found.page,
      id: found.node.id,
      desc: found.node.desc,
      via: found.node.desc === char ? 'content-desc' : 'learned-by-tap',
      textAfter: await fieldText(),
    })
    findings.typed = typedChars
    save()
  }
  await snap('typed')
  findings.typed = typedChars
  findings.finalText = await fieldText()
  findings.finalState = await cdpEval('window.__state()')
  findings.dumpsysEnd = subtypeLines(await dumpsys('05-end'))
  save()
  phase(`PROBE final text ${JSON.stringify(findings.finalText)}`)
  if (findings.finalText !== TARGET) {
    throw new Error(
      `typed ${JSON.stringify(findings.finalText)}, wanted ${JSON.stringify(TARGET)}`,
    )
  }
}, 600_000)

function slug(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 30)
}

function subtypeLines(dump: string): string[] {
  return dump
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /subtype|locale/i.test(line))
    .slice(0, 80)
}

// Lines of `dumpsys input_method` that name the current subtype.
function activeLocaleLines(dump: string): string[] {
  return dump
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) =>
      /(mCurrentSubtype|mCurSubtype|CurrentSubtype|current.*subtype)/i.test(
        line,
      ),
    )
}

type Row = {text: string; center: [number, number]}

function searchRows(xml: string): Row[] {
  return parseXml(xml)
    .filter((node) => node.attrs['resource-id'] === 'android:id/title')
    .map((node) => {
      const [left, top, right, bottom] = nodeBounds(node)
      return {
        text: node.attrs.text ?? '',
        center: [
          Math.floor((left + right) / 2),
          Math.floor((top + bottom) / 2),
        ] as [number, number],
      }
    })
}

// 0 for the bare language name, 1 for the full tag's name, -1 for anything else.
function rank(label: string): number {
  const folded = label.trim().toLocaleLowerCase(LANGUAGE)
  const is = (names: string[]) =>
    names.some((name) => name.toLocaleLowerCase(LANGUAGE) === folded)
  if (is([ENGLISH_NAME, NATIVE_NAME])) {
    return 0
  }
  return is(FULL_NAMES) ? 1 : -1
}

async function secure(key: string): Promise<string> {
  return (await adbOutput(['shell', 'settings', 'get', 'secure', key])).trim()
}

// Gboard's enabled subtype hashes, from `enabled_input_methods` (`ime;hash;hash:ime2;...`).
async function enabledSubtypes(): Promise<string[]> {
  const gboard = (await secure('enabled_input_methods'))
    .split(':')
    .find((entry) => entry.startsWith(`${GBOARD}/`))
  return gboard?.split(';').slice(1) ?? []
}

// The BCP 47 tag `dumpsys input_method` gives the subtype with this hash code.
async function subtypeTag(hash: string): Promise<string | undefined> {
  const dump = await adbOutput(['shell', 'dumpsys', 'input_method'])
  // A hash can appear twice: in Gboard's static list (no tag) and as an added subtype (with a tag).
  const lines = dump
    .split(/\r?\n/)
    .filter((candidate) => candidate.includes(`mSubtypeHashCode=${hash}`))
  const tag = lines
    .map((line) => line.match(/mSubtypeLanguageTag=(\S+)/)?.[1])
    .find(Boolean)
  const locale = lines
    .map((line) => line.match(/mSubtypeLocale=(\S+)/)?.[1])
    .find(Boolean)
  return tag ?? locale?.replaceAll('_', '-')
}

async function selectedSubtype(): Promise<{
  hash: string
  tag: string | undefined
}> {
  const hash = await secure('selected_input_method_subtype')
  return {hash, tag: await subtypeTag(hash)}
}
