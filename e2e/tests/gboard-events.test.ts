import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {inject, test} from 'vitest'
import {cdpEval} from '../../src/device/cdp.ts'
import {pagePort, pageUrl} from '../../src/device/page-url.ts'
import {Device} from '../../src/device/u2.ts'
import {nodeKeys, packageNodes} from '../../src/gboard/hierarchy.ts'
import {LAYOUTS, panelTabs, shownLayout} from '../../src/gboard/symbols.ts'
import {openKeyboard, shifted} from '../../src/gboard/typing.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
const WINDOW_MS = 3000
const POLL_MS = 50
type Language = 'en' | 'ja'
type Point = [number, number]
type Event = [type: string, generatedUptimeMs: number, receivedUptimeMs: number]
type Snapshot = Awaited<ReturnType<typeof snapshot>>
type State = (next: Snapshot, before: Snapshot) => boolean
type Key = (before: Snapshot) => Point | undefined

async function snapshot(device: Device) {
  const [started, ended, xml] = (await device.rpc('probeSnapshot', {}, 3)) as [
    number,
    number,
    string,
  ]
  const nodes = packageNodes(xml, GBOARD)
  const keys = nodeKeys(nodes)
  const tabs = panelTabs(xml)
  return {
    started,
    ended,
    nodes,
    keys,
    tabs,
    shift: shifted(keys),
    signature: JSON.stringify([
      nodes.map(({id, label}) => [id, label]).sort(),
      tabs.find((tab) => tab.selected)?.label,
    ]),
  }
}

const id =
  (resourceId: string): Key =>
  (before) =>
    before.nodes.find((node) => node.id === resourceId)?.center
const letter: Key = ({keys}) => keys.get('a') ?? keys.get('A')
const tab =
  (label: string): Key =>
  ({tabs}) =>
    tabs.find((item) => item.label === label)?.center
const layout =
  (lang: Language, expected: string): State =>
  ({nodes}) =>
    shownLayout(LAYOUTS[lang], nodes) === expected
const shift =
  (on: boolean): State =>
  (next) =>
    next.shift === on
const tabSelected =
  (label: string): State =>
  ({tabs}) =>
    tabs.some((item) => item.label === label && item.selected)

function point(key: Key, before: Snapshot, kind: string): Point {
  const found = key(before)
  if (found === undefined) {
    throw new Error(
      `Missing ${kind} key. Labels: ${[...before.keys.keys()].join(', ')}`,
    )
  }
  return found
}

function qualifies([type]: Event): boolean {
  return (
    type === 'TYPE_WINDOW_CONTENT_CHANGED' ||
    type === 'TYPE_WINDOWS_CHANGED' ||
    type.startsWith('TYPE_VIEW_')
  )
}

type Row = {
  kind: string
  eventCount: number
  treeStateMs: number | null
  treeChangedMs: number | null
  fieldChangedMs: number | null
  lastEventMs: number | null
}

function quantile(values: number[], fraction: number): string {
  const sorted = [...values].sort((a, b) => a - b)
  if (!sorted.length) {
    return '—'
  }
  const index = (sorted.length - 1) * fraction
  const low = Math.floor(index)
  return (
    sorted[low]! +
    (sorted[Math.ceil(index)]! - sorted[low]!) * (index - low)
  ).toFixed(1)
}

function summarize(lang: Language, rows: Row[], warmup: string): string {
  const lines = [
    lang,
    warmup,
    'kind n %with-events paired-n median-ms p95-ms last-before-tree no-event changed-no-event events-no-change expected-tree-unseen',
  ]
  for (const [kind, group] of Map.groupBy(rows, (row) => row.kind)) {
    const noEvent = group.filter((row) => row.eventCount === 0)
    const changed = (row: Row) =>
      row.treeChangedMs !== null || row.fieldChangedMs !== null
    const deltas = group.flatMap(({lastEventMs, treeStateMs}) =>
      lastEventMs === null || treeStateMs === null
        ? []
        : [lastEventMs - treeStateMs],
    )
    lines.push(
      [
        kind,
        group.length,
        (100 * (1 - noEvent.length / group.length)).toFixed(0),
        deltas.length,
        quantile(deltas, 0.5),
        quantile(deltas, 0.95),
        deltas.filter((delta) => delta < 0).length,
        noEvent.length,
        noEvent.filter(changed).length,
        group.filter((row) => row.eventCount > 0 && !changed(row)).length,
        group.filter((row) => row.treeStateMs === null).length,
      ].join(' '),
    )
  }
  return `${lines.join('\n')}\n`
}

test('Gboard events after physical key taps', async () => {
  const config = inject('thumbjar')
  if (!config || !process.env.THUMBJAR_GBOARD_EVENTS_JAR) {
    throw new Error(
      'Use the Gboard probe project and set THUMBJAR_GBOARD_EVENTS_JAR',
    )
  }
  const lang = config.keyboard
  const out = join(inject('thumbjarOutDir') ?? 'out', 'gboard-events')
  mkdirSync(out, {recursive: true})
  const path = join(out, `${lang}.jsonl`)
  writeFileSync(path, '')
  const rows: Row[] = []
  let connected: Device | undefined
  let warmup = 'Callback check did not run.'
  try {
    const device = await openKeyboard(
      'gboard-events',
      {url: pageUrl(config.page, pagePort()), keyboard: lang, out},
      async () => {
        connected ??= await Device.connect()
        return connected
      },
      {},
    )
    const [allCallbacks, gboardCallbacks] = (await device.rpc(
      'probeEventTotals',
    )) as [number, number]
    warmup = `Callbacks since server startup through keyboard setup: ${allCallbacks} total, ${gboardCallbacks} from Gboard.`
    if (allCallbacks === 0) {
      throw new Error(
        'The UiAutomation callback saw no events during keyboard setup',
      )
    }
    // Record input at the field, without CDP round trips in the polling loop.
    await cdpEval(`(() => {
      const field = document.getElementById('ed');
      window.__probeArm = () => {
        window.__probeField = { changed: null, before: field.textContent };
      };
      field.addEventListener('input', () => {
        const probe = window.__probeField;
        if (probe && probe.changed === null && field.textContent !== probe.before) {
          probe.changed = Date.now();
        }
      });
    })()`)

    const measure = async (
      kind: string,
      key: Key,
      expected: State,
      repetition: number,
    ) => {
      const before = await snapshot(device)
      const target = point(key, before, kind)
      await cdpEval('window.__probeArm()', false)
      const [tapUptimeMs, tapWallTimeMs] = (await device.rpc(
        'probeClick',
        target,
        3,
      )) as [number, number]
      const expectedBeforeTap = expected(before, before)
      let treeStateMs: number | null = null
      let treeSampleStartedMs: number | null = null
      let treeChangedMs: number | null = null
      let lastNegativeSampleStartedMs = before.started - tapUptimeMs
      let samples = 0
      let next = before
      while (next.ended < tapUptimeMs + WINDOW_MS) {
        const requestedAt = performance.now()
        next = await snapshot(device)
        if (next.ended > tapUptimeMs + WINDOW_MS) {
          break
        }
        samples++
        if (next.nodes.length && next.signature !== before.signature) {
          treeChangedMs ??= next.ended - tapUptimeMs
        }
        if (treeStateMs === null && !expectedBeforeTap) {
          if (expected(next, before)) {
            treeStateMs = next.ended - tapUptimeMs
            treeSampleStartedMs = next.started - tapUptimeMs
          } else if (next.nodes.length) {
            lastNegativeSampleStartedMs = next.started - tapUptimeMs
          }
        }
        await delay(Math.max(0, POLL_MS - (performance.now() - requestedAt)))
      }

      const events = (await device.rpc(
        'probeEvents',
        [tapUptimeMs],
        3,
      )) as Event[]
      const inWindow = events.filter(
        ([, , received]) => received <= tapUptimeMs + WINDOW_MS,
      )
      const relevant = inWindow.filter(qualifies)
      const arrivals = relevant.map(([, , time]) => time - tapUptimeMs)
      const lastEventMs = arrivals.length ? Math.max(...arrivals) : null
      const field = (await cdpEval(
        `({...window.__probeField, after: document.getElementById('ed').textContent})`,
        false,
      )) as {changed: number | null; before: string; after: string}
      const fieldDelta =
        field.changed === null ? null : field.changed - tapWallTimeMs
      const fieldChangedMs =
        fieldDelta !== null && fieldDelta >= 0 && fieldDelta <= WINDOW_MS
          ? fieldDelta
          : null
      const row: Row = {
        kind,
        eventCount: relevant.length,
        lastEventMs,
        treeStateMs,
        treeChangedMs,
        fieldChangedMs,
      }
      rows.push(row)
      appendFileSync(
        path,
        `${JSON.stringify({
          ...row,
          repetition,
          tapUptimeMs,
          tapWallTimeMs,
          field,
          expectedBeforeTap,
          key: before.nodes.find((node) =>
            node.center.every((value, i) => value === target[i]),
          )?.label,
          target,
          beforeShift: before.shift ?? null,
          samples,
          treeSampleStartedMs,
          lastNegativeSampleStartedMs,
          firstEventMs: arrivals.length ? Math.min(...arrivals) : null,
          eventTypes: [...new Set(relevant.map(([type]) => type))],
          events: inWindow,
          lateEvents: events.length - inWindow.length,
          eventAtOrAfterTree:
            treeStateMs === null
              ? null
              : arrivals.some((time) => time >= treeStateMs),
          eventAfterTree:
            treeStateMs === null
              ? null
              : arrivals.some((time) => time > treeStateMs),
        })}\n`,
      )
    }

    const setup = async (key: Key, ready?: State) => {
      const before = await snapshot(device)
      await device.click(...point(key, before, 'setup'))
      for (let attempt = 0; attempt < 30; attempt++) {
        await delay(100)
        if (!ready || ready(await snapshot(device), before)) {
          await delay(250)
          return
        }
      }
      throw new Error('Keyboard did not reach the setup state')
    }

    const letters = layout(lang, 'letters')
    const alphabet = layout('ja', 'alphabet')
    const pad = layout('ja', 'pad')
    const rich = layout('ja', 'richSymbols')
    const symbolPage =
      (first: boolean): State =>
      (next) =>
        layout('en', 'symbols')(next, next) &&
        next.nodes.some(
          (node) =>
            node.id === 'key_pos_shift' &&
            node.label === (first ? 'More symbols' : 'Symbols'),
        )
    const switchSymbols = id('key_pos_switch_to_symbol')
    const switchPad = id('key_pos_switch_hiragana_alphabet')
    const back = id('key_pos_back_to_prime')
    const toggleShift = id('key_pos_shift')

    for (let repetition = 1; repetition <= 10; repetition++) {
      await measure(
        'letter',
        letter,
        (next, before) =>
          letters(next, before) &&
          next.shift !== undefined &&
          next.signature !== before.signature,
        repetition,
      )
      await setup(id('key_pos_del'))
    }

    if ((await snapshot(device)).shift === true) {
      await setup(toggleShift, shift(false))
    }
    for (let repetition = 1; repetition <= 10; repetition++) {
      await measure('shift-on', toggleShift, shift(true), repetition)
      await measure('shift-off', toggleShift, shift(false), repetition)
    }

    for (let repetition = 1; repetition <= 10; repetition++) {
      if (lang === 'en') {
        await measure(
          'symbols-open',
          switchSymbols,
          symbolPage(true),
          repetition,
        )
        await measure(
          'symbols-page-2',
          toggleShift,
          symbolPage(false),
          repetition,
        )
        await measure(
          'symbols-page-1',
          toggleShift,
          symbolPage(true),
          repetition,
        )
        await measure('symbols-back', back, letters, repetition)
      } else {
        await measure('alphabet-open', switchSymbols, alphabet, repetition)
        await measure('number-pad-open', switchPad, pad, repetition)
        await measure('symbols-open', switchSymbols, rich, repetition)
        if (
          !(await snapshot(device)).tabs.some(
            (item) => item.selected && item.label === '一般',
          )
        ) {
          await setup(tab('一般'), tabSelected('一般'))
        }
        await measure(
          'rich-symbol-tab',
          tab('括弧'),
          tabSelected('括弧'),
          repetition,
        )
        await measure('symbols-back', back, pad, repetition)
        await measure('number-pad-back', switchPad, letters, repetition)
      }
    }

    if (lang === 'ja') {
      await setup(switchSymbols, alphabet)
    }
    for (let repetition = 1; repetition <= 10; repetition++) {
      await setup(letter)
      await measure(
        'auto-shift-period',
        id('key_pos_bottom_symbol_2'),
        shift(true),
        repetition,
      )
      await measure(
        'auto-shift-space',
        id('key_pos_space'),
        (next, before) => before.shift === false && shift(true)(next, before),
        repetition,
      )
    }
  } finally {
    writeFileSync(join(out, 'summary.txt'), summarize(lang, rows, warmup))
    await connected?.close()
  }
})
