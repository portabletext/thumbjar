// Throwaway probe for #64 (branch probe/ja-romaji): how Japanese Gboard produces ！ and 「. It taps Gboard by
// label, captures the field, the hierarchy and a screenshot after every tap, and logs the committed text with
// its code points to `romaji-probe.log`. Each sequence catches its own error so the rest still run.

import {appendFileSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {adb} from '../device/adb.ts'
import {cdpEval} from '../device/cdp.ts'
import type {Device} from '../device/u2.ts'
import {phase, sleep, throwIfAborted, writeArtifact} from '../device/util.ts'
import {nodeBounds, parseXml} from './hierarchy.ts'
import {restoreLetterPage} from './key-map.ts'
import {panelTabs} from './symbols.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
const PREFIX = `${GBOARD}:id/`

type Node = {
  id: string
  desc: string
  text: string
  label: string
  bounds: [number, number, number, number]
  center: [number, number]
}

type FieldState = {text: string | null; events: Record<string, unknown>[]}

function nodes(xml: string): Node[] {
  return parseXml(xml)
    .filter(({tag, attrs}) => tag === 'node' && attrs.package === GBOARD)
    .flatMap((node) => {
      if (!node.attrs.bounds) {
        return []
      }
      const bounds = nodeBounds(node)
      const desc = node.attrs['content-desc'] ?? ''
      const text = node.attrs.text ?? ''
      return [
        {
          id: (node.attrs['resource-id'] ?? '').replace(PREFIX, ''),
          desc,
          text,
          label: desc || text,
          bounds,
          center: [
            Math.floor((bounds[0] + bounds[2]) / 2),
            Math.floor((bounds[1] + bounds[3]) / 2),
          ] as [number, number],
        },
      ]
    })
}

export function codePoints(value: string | null): string {
  if (value === null) {
    return 'null'
  }
  return [...value]
    .map(
      (character) =>
        `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`,
    )
    .join(' ')
}

/** The texts of the strip above the first key row: candidates while composing, header buttons otherwise. */
function strip(all: Node[]): string[] {
  const keys = all.filter(
    ({id}) =>
      id.startsWith('key_pos_') &&
      !id.startsWith('key_pos_header_') &&
      id !== 'key_pos_show_more_candidates',
  )
  if (keys.length === 0) {
    return []
  }
  const top = Math.min(...keys.map(({bounds}) => bounds[1]))
  return all
    .filter(
      ({bounds, id, label}) =>
        bounds[3] <= top &&
        label !== '' &&
        !id.startsWith('key_pos_header_') &&
        bounds[3] - bounds[1] < 200,
    )
    .map(({label}) => label)
}

/** The composition left open by the events since `from`, `null` when none is open. */
function openComposition(events: Record<string, unknown>[]): string | null {
  let open: string | null = null
  for (const event of events) {
    if (event.type === 'compositionstart') {
      open = ''
    } else if (event.type === 'compositionupdate') {
      open = typeof event.data === 'string' ? event.data : ''
    } else if (event.type === 'compositionend') {
      open = null
    }
  }
  return open
}

export async function romajiProbe(
  device: Device,
  out: string,
  only: string,
): Promise<void> {
  const directory = join(out, 'romaji-probe', only)
  mkdirSync(directory, {recursive: true})
  const log = join(out, 'romaji-probe.log')
  const write = (line: string) => {
    appendFileSync(log, `${line}\n`)
    phase(`romaji probe: ${line}`)
  }
  let order = 0
  let sequenceStart = 0
  let sequenceText = ''

  const field = async () =>
    (await cdpEval('window.__state()')) as unknown as FieldState

  async function snap(label: string): Promise<{xml: string; all: Node[]}> {
    throwIfAborted()
    const xml = await device.dumpHierarchy()
    const state = await field()
    const all = nodes(xml)
    const events = state.events.slice(sequenceStart)
    const text = state.text ?? ''
    const added = text.startsWith(sequenceText)
      ? text.slice(sequenceText.length)
      : `(field changed: ${text})`
    const composing = openComposition(events)
    const record = {
      label,
      text: state.text,
      textCodePoints: codePoints(state.text),
      addedInSequence: added,
      addedCodePoints: codePoints(added),
      composing,
      composingCodePoints: codePoints(composing),
      strip: strip(all),
      gboardLabels: all.flatMap(({desc, text}) => [desc, text]).filter(Boolean),
      eventsInSequence: events.map(({type, inputType, data, isComposing}) => ({
        type,
        inputType,
        data,
        isComposing,
      })),
    }
    const base = join(
      directory,
      `${String(++order).padStart(3, '0')}-${label.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 80)}`,
    )
    writeArtifact(`${base}.xml`, xml)
    writeArtifact(`${base}.json`, JSON.stringify(record, null, 2))
    write(
      `${String(order).padStart(3, '0')} ${label} | field ${JSON.stringify(state.text)} [${record.textCodePoints}] | added ${JSON.stringify(added)} [${record.addedCodePoints}] | composing ${JSON.stringify(composing)} [${record.composingCodePoints}] | strip ${JSON.stringify(record.strip)}`,
    )
    try {
      await device.screenshot(base)
    } catch (error) {
      throwIfAborted()
      write(`screenshot failed for ${label}: ${String(error)}`)
    }
    return {xml, all}
  }

  async function find(
    describe: string,
    match: (node: Node) => boolean,
  ): Promise<Node> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const found = nodes(await device.dumpHierarchy()).find(match)
      if (found) {
        return found
      }
      await sleep(0.3)
    }
    throw new Error(`romaji probe: no Gboard node ${describe}`)
  }

  async function tap(describe: string, match: (node: Node) => boolean) {
    const node = await find(describe, match)
    write(
      `tap ${describe}: ${node.id} ${JSON.stringify(node.label)} at ${node.center.join(',')}`,
    )
    await device.click(...node.center)
    await sleep(0.6)
  }

  const byId = (id: string, label?: string) => (node: Node) =>
    node.id === id && (label === undefined || node.label === label)

  async function startSequence(name: string) {
    write(`=== ${name}`)
    await restoreLetterPage(device)
    const state = await field()
    sequenceStart = state.events.length
    sequenceText = state.text ?? ''
  }

  async function commit(name: string) {
    const state = await field()
    const composing = openComposition(state.events.slice(sequenceStart))
    if (composing === null) {
      write(`${name}: nothing composing, no Enter`)
      await snap(`${name}-no-commit-needed`)
      return
    }
    await tap('Enter', byId('key_pos_ime_action'))
    await sleep(0.6)
    await snap(`${name}-after-enter`)
  }

  /** From the kana page, the route thumbjar's key map takes to the 一般 tab of the rich symbol panel. */
  async function openGeneralTab(name: string) {
    await tap(
      'アルファベット入力キーボード',
      byId('key_pos_switch_to_symbol', 'アルファベット入力キーボード'),
    )
    await snap(`${name}-alphabet`)
    await tap(
      '数字キーボード',
      byId('key_pos_switch_hiragana_alphabet', '数字キーボード'),
    )
    await snap(`${name}-12key-symbols`)
    await tap(
      '記号キーボード',
      byId('key_pos_switch_to_symbol', '記号キーボード'),
    )
    let {xml} = await snap(`${name}-panel`)
    const tabs = panelTabs(xml)
    const general = tabs.find(({label}) => label === '一般')
    if (general && !general.selected) {
      write(`tap tab 一般 at ${general.center.join(',')}`)
      await device.click(...general.center)
      await sleep(0.6)
      xml = (await snap(`${name}-panel-一般`)).xml
    }
    return xml
  }

  async function tapCell(name: string, cell: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const xml = await device.dumpHierarchy()
      const all = nodes(xml)
      const found = all.find(
        ({desc, bounds}) => desc === cell && bounds[3] - bounds[1] > 60,
      )
      if (found) {
        write(`tap cell ${cell} at ${found.center.join(',')}`)
        await device.click(...found.center)
        await sleep(0.8)
        await snap(`${name}-after-${cell}`)
        return
      }
      const grid = all.find(({id}) => id === 'expression_view_pager')
      if (!grid) {
        break
      }
      const x = grid.center[0]
      const [, top, , bottom] = grid.bounds
      // Finger down the grid: scrolls the panel back toward its first row.
      await device.swipe(x, top + 50, x, bottom - 50, 0.4)
      await sleep(0.6)
    }
    throw new Error(`romaji probe: no 一般 cell ${cell}`)
  }

  async function backToKana(name: string) {
    await tap('文字キーボード', byId('key_pos_back_to_prime'))
    await snap(`${name}-back-12key`)
    await tap(
      'かな入力キーボード',
      byId('key_pos_switch_hiragana_alphabet', 'かな入力キーボード'),
    )
    await snap(`${name}-back-kana`)
  }

  async function sequence(name: string, work: () => Promise<void>) {
    if (name !== only) {
      return
    }
    try {
      await startSequence(name)
      await snap(`${name}-start`)
      await work()
    } catch (error) {
      throwIfAborted()
      write(`${name} FAILED: ${String(error)}`)
      await snap(`${name}-failed`).catch(() => {})
    }
  }

  // 1. The ASCII keys on thumbjar's route, alone and after a composing letter.
  for (const [name, letter, cell] of [
    ['bang', '', '感嘆符'],
    ['bracket', '', '左角かっこ'],
    ['a-bang', 'a', '感嘆符'],
    ['a-bracket', 'a', '左角かっこ'],
  ] as const) {
    await sequence(name, async () => {
      if (letter) {
        await tap(`letter ${letter}`, byId('key_pos_1_0', letter))
        await snap(`${name}-composing-${letter}`)
      }
      await openGeneralTab(name)
      await tapCell(name, cell)
      await backToKana(name)
      await commit(name)
    })
  }

  // 2. The 括弧 tab of the rich symbol panel, every scroll position, then its first かぎかっこ cell.
  await sequence('kakko-tab', async () => {
    const xml = await openGeneralTab('kakko')
    const tab = panelTabs(xml).find(({label}) => label === '括弧')
    if (!tab) {
      throw new Error('no 括弧 tab')
    }
    write(`tap tab 括弧 at ${tab.center.join(',')}`)
    await device.click(...tab.center)
    await sleep(0.8)
    let {all} = await snap('kakko-tab-0')
    let previous = JSON.stringify(all.map(({label}) => label))
    for (let page = 1; page < 6; page++) {
      const grid = all.find(({id}) => id === 'expression_view_pager')
      if (!grid) {
        break
      }
      const x = grid.center[0]
      const [, top, , bottom] = grid.bounds
      await device.swipe(x, bottom - 50, x, top + 50, 0.4)
      await sleep(0.8)
      all = (await snap(`kakko-tab-${page}`)).all
      const labels = JSON.stringify(all.map(({label}) => label))
      if (labels === previous) {
        break
      }
      previous = labels
    }
    // Back to the top, then type the first cell named like a かぎかっこ to see the glyph it commits.
    const grid = all.find(({id}) => id === 'expression_view_pager')
    if (grid) {
      for (let swipe = 0; swipe < 6; swipe++) {
        await device.swipe(
          grid.center[0],
          grid.bounds[1] + 50,
          grid.center[0],
          grid.bounds[3] - 50,
          0.3,
        )
      }
      await sleep(0.8)
    }
    all = (await snap('kakko-tab-top')).all
    const cell = all.find(
      ({desc, bounds}) =>
        /かぎ|鉤/.test(desc) &&
        desc.startsWith('左') &&
        bounds[3] - bounds[1] > 60,
    )
    if (cell) {
      write(`tap cell ${cell.desc} at ${cell.center.join(',')}`)
      await device.click(...cell.center)
      await sleep(0.8)
      await snap(`kakko-after-${cell.desc}`)
    } else {
      write('no left かぎかっこ cell by name on the 括弧 tab top')
    }
    await backToKana('kakko')
    await commit('kakko')
  })

  // 3. Long-press popups of the kana page's punctuation keys while composing, released off the keyboard.
  await sequence('kana-popups', async () => {
    await tap('letter a', byId('key_pos_1_0', 'a'))
    await snap('popups-composing-a')
    for (const id of [
      'key_pos_qwerty_globe',
      'key_pos_bottom_symbol_1',
      'key_pos_bottom_symbol_2',
      'key_pos_1_9',
    ]) {
      try {
        const key = await find(id, byId(id))
        write(
          `hold ${id} ${JSON.stringify(key.label)} at ${key.center.join(',')}`,
        )
        await device.rpc('injectInputEvent', [0, ...key.center, 0])
        await sleep(1.2)
        await snap(`popup-${id}-${key.label}`)
        // Slide off the keyboard before lifting, which cancels on Gboard.
        await device.rpc('injectInputEvent', [2, key.center[0], 300, 0])
        await sleep(0.2)
        await device.rpc('injectInputEvent', [1, key.center[0], 300, 0])
        await sleep(0.6)
        await snap(`popup-${id}-released`)
      } catch (error) {
        throwIfAborted()
        write(`popup ${id} FAILED: ${String(error)}`)
      }
    }
    // The composing-mode ？ key tapped once: what it composes and commits.
    try {
      await tap('composing globe key', byId('key_pos_qwerty_globe'))
      await snap('popups-after-globe-tap')
    } catch (error) {
      throwIfAborted()
      write(`globe tap FAILED: ${String(error)}`)
    }
    await commit('kana-popups')
  })

  // 4. Not a touch: key events through `adb shell input text` while composing in kana mode, as a hardware
  // keyboard would send them, to see Gboard's romaji table for ! and [.
  for (const [name, input] of [
    ['adb-a-bang', 'a!'],
    ['adb-a-bracket', 'a['],
  ] as const) {
    await sequence(name, async () => {
      write(`adb shell input text ${input}`)
      await adb(['shell', 'input', 'text', input])
      await sleep(1)
      await snap(`${name}-composing`)
      await commit(name)
    })
  }
  await restoreLetterPage(device).catch(() => {})
  const after = await field()
  write(
    `end ${only}: field ${JSON.stringify(after.text)} [${codePoints(after.text)}]`,
  )
}
