// thumbjar-test-count: 3
// Throwaway probe, branch probe/russian-generic only. Can Gboard drive a non-composing language with no
// language-specific data? Everything below is derived from the locale tag `PROBE_LOCALE` (default `ru`), Gboard's
// resource ids, and what the page receives. `thumbjar-test-count: 3` above only widens `thumbjar run`'s cap.
//
// Artifacts in out/probe-<locale>/: NN-<name>.xml + .jpg for every screen, <page>.keys.json for every keyboard page,
// dumpsys-*.txt, findings.json.

import {mkdirSync, writeFileSync} from 'node:fs'
import {inject, test} from 'vitest'
import {adb, adbOutput} from '../../src/device/adb.ts'
import {cdpEval} from '../../src/device/cdp.ts'
import {pagePort, pageUrl} from '../../src/device/page-url.ts'
import {Device} from '../../src/device/u2.ts'
import {phase, sleep} from '../../src/device/util.ts'
import {nodeBounds, parseXml} from '../../src/gboard/hierarchy.ts'
import {openKeyboard} from '../../src/gboard/typing.ts'

const LOCALE = process.env.PROBE_LOCALE ?? 'ru'
const TARGET = process.env.PROBE_TEXT ?? 'Привет, мир! 123'
// The two names the settings list can show, both from the tag alone.
const ENGLISH_NAME = new Intl.DisplayNames('en', {type: 'language'}).of(LOCALE)!
const NATIVE_NAME = new Intl.DisplayNames(LOCALE, {type: 'language'}).of(
  LOCALE,
)!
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

async function tapId(id: string): Promise<boolean> {
  const node = (await keyboard()).find((candidate) => candidate.id === id)
  if (!node) {
    return false
  }
  await device.click(...node.center)
  await sleep(0.8)
  return true
}

async function fieldText(): Promise<string> {
  const state = (await cdpEval('window.__state()')) as {text: string | null}
  return (state.text ?? '').replaceAll(' ', ' ')
}

// Paths from the letter layout to each page, by control key ids only.
const BASE_PAGES: Record<string, string[]> = {
  'letters': [],
  'letters-shift': ['key_pos_shift'],
  'symbols': ['key_pos_switch_to_symbol'],
  'symbols-more': ['key_pos_switch_to_symbol', 'key_pos_shift'],
}
const pages: Record<string, string[]> = {...BASE_PAGES}

async function goHome(): Promise<void> {
  for (let tap = 0; tap < 3; tap++) {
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

async function visit(path: string[]): Promise<KeyNode[]> {
  await goHome()
  for (const id of path) {
    if (!(await tapId(id))) {
      throw new Error(`no ${id} on the way along ${path.join(' > ')}`)
    }
  }
  return keyboard()
}

test(`Probe: add ${LOCALE} through Gboard settings by its Intl name`, async () => {
  device = await Device.connect()
  findings.dumpsysInitial = subtypeLines(await dumpsys('00-initial'))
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
  const names = `${escape(ENGLISH_NAME)}|${escape(NATIVE_NAME)}`
  const row = device.find({
    resourceId: 'android:id/title',
    textMatches: `(?i)^(${names})( .*)?$`,
  })
  await row.wait(5)
  await snap('search-typed')
  if (!(await row.exists())) {
    await adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
    await row.wait(3)
    await snap('search-after-back')
  }
  const rowText = await row.getText()
  findings.searchRow = rowText
  phase(`PROBE search row ${JSON.stringify(rowText)}`)
  await row.click()
  await sleep(2)
  const layoutsXml = await snap('layouts')
  findings.layoutTiles = parseXml(layoutsXml)
    .filter((node) => node.attrs['content-desc'])
    .map((node) => ({
      desc: node.attrs['content-desc'],
      selected: node.attrs.selected,
      checked: node.attrs.checked,
    }))
  save()
  const done = device.find({textMatches: '(?i)^(Done|Add)$'})
  await done.wait(10)
  await done.click()
  await sleep(2)
  await snap('after-done')
  findings.dumpsysAfterAdd = subtypeLines(await dumpsys('01-after-add'))
  save()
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
    if (active.some((line) => matchesLocale(line))) {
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
  save()

  // Every page, its keys and the ids that lead on from it.
  const keyPages: Record<string, KeyNode[]> = {}
  const queue = Object.keys(BASE_PAGES)
  while (queue.length) {
    const name = queue.shift()!
    let nodes: KeyNode[]
    try {
      nodes = await visit(pages[name]!)
    } catch (error) {
      keyPages[name] = []
      phase(`PROBE page ${name} unreachable: ${String(error)}`)
      continue
    }
    keyPages[name] = nodes
    await snap(`page-${name}`)
    writeFileSync(`${out}/${name}.keys.json`, JSON.stringify(nodes, null, 2))
    for (const node of nodes) {
      if (/^key_pos_non_prime_category_[1-9]$/.test(node.id)) {
        const next = `cat-${node.id.replace('key_pos_non_prime_category_', '')}-${slug(node.desc)}`
        if (!pages[next]) {
          pages[next] = [...pages[name]!, node.id]
          queue.push(next)
        }
      }
    }
  }
  await goHome()
  findings.pages = Object.fromEntries(
    Object.entries(keyPages).map(([name, nodes]) => [
      name,
      {
        path: pages[name],
        controls: nodes
          .filter((node) => !TYPING_ID.test(node.id))
          .map((node) => `${node.id}=${node.desc || node.text}`),
        typing: nodes
          .filter((node) => TYPING_ID.test(node.id))
          .map((node) => node.desc || node.text),
        // Typing keys whose content-desc is not one grapheme: a spoken name, or none.
        named: nodes
          .filter(
            (node) =>
              TYPING_ID.test(node.id) && graphemes(node.desc).length !== 1,
          )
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
  for (const [name, path] of Object.entries(pages)) {
    if (name.startsWith('letters')) {
      continue
    }
    const named = (await visit(path)).filter(
      (node) => TYPING_ID.test(node.id) && graphemes(node.desc).length !== 1,
    )
    for (const key of named) {
      const nodes = await visit(path)
      const fresh = nodes.find((node) => node.id === key.id)
      if (!fresh) {
        continue
      }
      const before = await fieldText()
      await device.click(...fresh.center)
      await sleep(0.7)
      const after = await fieldText()
      const typed = after.startsWith(before)
        ? after.slice(before.length)
        : `!${after}`
      learned.push({page: name, id: key.id, desc: key.desc, typed})
      for (let del = 0; del < Math.max(1, graphemes(typed).length); del++) {
        if ((await fieldText()) === before) {
          break
        }
        await tapId('key_pos_del')
      }
    }
  }
  findings.learned = learned
  save()

  await cdpEval("window.__action('load', '')")
  const typedChars: unknown[] = []
  for (const char of graphemes(TARGET).map((segment) => segment.segment)) {
    if (char === ' ') {
      await tapId('key_pos_space')
      typedChars.push({char, id: 'key_pos_space'})
      continue
    }
    let done = false
    for (const [name, path] of Object.entries(pages)) {
      const nodes = await visit(path)
      const byDesc = nodes.find(
        (node) => TYPING_ID.test(node.id) && node.desc === char,
      )
      const byLearned = byDesc
        ? undefined
        : learned.find((entry) => entry.page === name && entry.typed === char)
      const node =
        byDesc ?? nodes.find((candidate) => candidate.id === byLearned?.id)
      if (node) {
        await device.click(...node.center)
        await sleep(0.6)
        typedChars.push({
          char,
          page: name,
          id: node.id,
          desc: node.desc,
          via: byDesc ? 'content-desc' : 'learned-by-tap',
          textAfter: await fieldText(),
        })
        done = true
        break
      }
    }
    if (!done) {
      typedChars.push({char, missing: true})
    }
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

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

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

function matchesLocale(line: string): boolean {
  return new RegExp(
    `(locale=|languageTag=|mSubtypeLocale=)${LOCALE}\\b|${escape(NATIVE_NAME)}|${escape(ENGLISH_NAME)}`,
    'i',
  ).test(line)
}
