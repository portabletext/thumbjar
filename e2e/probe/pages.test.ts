import {mkdirSync, writeFileSync} from 'node:fs'
import {inject, test} from 'vitest'
import {adb} from '../../src/device/adb.ts'
import {cdpEval} from '../../src/device/cdp.ts'
import {pagePort, pageUrl} from '../../src/device/page-url.ts'
import {Device} from '../../src/device/u2.ts'
import {phase, sleep} from '../../src/device/util.ts'
import {nodeBounds, parseXml} from '../../src/gboard/hierarchy.ts'
import {openKeyboard} from '../../src/gboard/typing.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
const ID = `${GBOARD}:id/`
const EXCLUDED = new Set([
  'key_pos_del',
  'key_pos_ime_action',
  'key_pos_qwerty_globe',
  'key_pos_switch_to_next_language',
])
const isHeader = (id: string) => id.startsWith('key_pos_header_')
const singleOnly = process.env.PROBE_SINGLE_ONLY === '1'
const segmenter = new Intl.Segmenter()
const isCharacter = (text: string) => [...segmenter.segment(text)].length === 1

type KeyNode = {id: string; desc: string; center: [number, number]}

async function keyboard(device: Device) {
  // Emoji and other non-letter panels can lack a space key.
  for (let attempt = 0; attempt < 6; attempt++) {
    const xml = await device.dumpHierarchy()
    const nodes = parseXml(xml).flatMap((node): KeyNode[] => {
      const resourceId = node.attrs['resource-id'] ?? ''
      if (
        node.attrs.package !== GBOARD ||
        !resourceId.startsWith(`${ID}key_pos_`)
      ) {
        return []
      }
      const [left, top, right, bottom] = nodeBounds(node)
      return [
        {
          id: resourceId.slice(ID.length),
          desc: node.attrs['content-desc'] ?? '',
          center: [
            Math.floor((left + right) / 2),
            Math.floor((top + bottom) / 2),
          ],
        },
      ]
    })
    if (nodes.some((node) => !isHeader(node.id))) {
      return {xml, nodes}
    }
    await sleep(0.5)
  }
  throw new Error('Gboard hierarchy has no keyboard keys')
}

// The suggestion strip can change without a page change.
const fingerprint = (nodes: KeyNode[]) =>
  nodes
    .filter((node) => !isHeader(node.id))
    .map((node) => `${node.id}=${node.desc}`)
    .sort()
    .join('|')

type Reading = Awaited<ReturnType<typeof keyboard>> & {
  fingerprint: string
  text: string
}
type ClassifiedKey = Pick<KeyNode, 'id' | 'desc'> & {
  effect: 'types' | 'edge' | 'inert'
  typed?: string
  to?: string
}
type Page = {
  fingerprint: string
  name: string
  nodes: KeyNode[]
  keys: ClassifiedKey[]
}

async function settled(device: Device): Promise<Reading> {
  let previous: Reading | undefined
  for (let attempt = 0; attempt < 8; attempt++) {
    const dump = await keyboard(device)
    const state = (await cdpEval('window.__state()')) as {text: string | null}
    const current = {
      ...dump,
      fingerprint: fingerprint(dump.nodes),
      text: state.text ?? '',
    }
    if (
      current.fingerprint === previous?.fingerprint &&
      current.text === previous.text
    ) {
      return current
    }
    previous = current
    await sleep(0.2)
  }
  throw new Error('Gboard page and field did not settle')
}

test('Classify every reachable Gboard key by its effect', async () => {
  const {keyboard: lang, page} = inject('thumbjar')!
  const out = `${inject('thumbjarOutDir') ?? 'out'}/probe-pages-${lang}`
  mkdirSync(out, {recursive: true})
  const pages = new Map<string, Page>()
  const queued = new Set<string>()
  const timings: Array<{
    name: string
    batchSeconds: number
    singleSeconds: number
  }> = []
  const open = () =>
    openKeyboard(
      'probe',
      {url: pageUrl(page, pagePort()), out},
      () => Device.connect(),
      {},
    )
  let device = await open()
  const started = performance.now()
  const seconds = (since: number) => (performance.now() - since) / 1000
  let taps = 0

  function remember(reading: Reading, via: string) {
    const {fingerprint: fp, xml, nodes} = reading
    if (!pages.has(fp)) {
      const slug = via.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 30)
      const name = `p${pages.size}-${slug}`
      pages.set(fp, {fingerprint: fp, name, nodes, keys: []})
      writeFileSync(`${out}/page-${name}.xml`, xml)
    }
  }

  function route(from: string, to: string): ClassifiedKey[] | undefined {
    const paths = new Map<string, ClassifiedKey[]>([[from, []]])
    for (const [at, path] of paths) {
      if (at === to) {
        return path
      }
      for (const key of pages.get(at)?.keys ?? []) {
        if (key.to !== undefined && !paths.has(key.to)) {
          paths.set(key.to, [...path, key])
        }
      }
    }
    return undefined
  }

  async function tap({center}: KeyNode) {
    if (taps >= 400) {
      throw new Error('Reached the 400 keyboard-tap limit')
    }
    taps++
    await device.click(...center)
  }

  const clear = async () => {
    await cdpEval("window.__action('load', '')")
    return settled(device)
  }
  let live = await clear()
  const start = live.fingerprint
  remember(live, 'start')
  queued.add(start)

  async function prepare(target: Page) {
    live = await clear()
    let path = route(live.fingerprint, target.fingerprint)
    if (!path) {
      // A newly reached page may have no recorded exit yet.
      await adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
      device = await open()
      live = await clear()
      path = route(live.fingerprint, target.fingerprint)
    }
    if (!path) {
      throw new Error(
        `No recorded route to ${target.name} from ${pages.get(live.fingerprint)?.name ?? 'the reset page'}`,
      )
    }
    for (const edge of path) {
      const key = live.nodes.find(
        ({id, desc}) => id === edge.id && desc === edge.desc,
      )
      if (!key) {
        throw new Error(`Missing route key ${edge.id}`)
      }
      await tap(key)
      live = await settled(device)
      remember(live, edge.desc || edge.id)
      if (live.fingerprint !== edge.to) {
        throw new Error(`Route key ${edge.id} changed its landing page`)
      }
    }
    if (live.text) {
      live = await clear()
    }
    if (live.text || live.fingerprint !== target.fingerprint) {
      throw new Error(`Could not prepare ${target.name} with an empty field`)
    }
  }

  async function classify(target: Page, keys: KeyNode[]) {
    await prepare(target)
    const before = live
    // Resolve every coordinate from the same pre-tap dump.
    for (const key of keys) {
      const node = before.nodes.find(
        ({id, desc, center}) =>
          id === key.id &&
          desc === key.desc &&
          center[0] === key.center[0] &&
          center[1] === key.center[1],
      )
      if (!node) {
        throw new Error(`Could not locate ${key.id} on ${target.name}`)
      }
      await tap(node)
    }
    live = await settled(device)
    const moved = live.fingerprint !== before.fingerprint
    remember(live, keys[0]!.desc || keys[0]!.id)
    if (keys.length > 1) {
      if (!moved && live.text === keys.map(({desc}) => desc).join('')) {
        for (const {id, desc} of keys) {
          target.keys.push({id, desc, effect: 'types', typed: desc})
        }
      } else {
        const mid = Math.floor(keys.length / 2)
        await classify(target, keys.slice(0, mid))
        await classify(target, keys.slice(mid))
      }
      return
    }

    const {id, desc} = keys[0]!
    if (moved) {
      queued.add(live.fingerprint)
    }
    const typed = live.text !== before.text ? live.text : undefined
    target.keys.push({
      id,
      desc,
      effect: typed !== undefined ? 'types' : moved ? 'edge' : 'inert',
      ...(typed !== undefined ? {typed} : {}),
      ...(moved ? {to: live.fingerprint} : {}),
    })
  }

  try {
    // The queue grows as individual taps establish edges.
    for (const fp of queued) {
      const target = pages.get(fp)!
      const keys = target.nodes.filter(
        ({id}) => !isHeader(id) && !EXCLUDED.has(id),
      )
      const batch = singleOnly ? [] : keys.filter(({desc}) => isCharacter(desc))
      const timing = {name: target.name, batchSeconds: 0, singleSeconds: 0}
      timings.push(timing)
      if (batch.length) {
        const began = performance.now()
        try {
          await classify(target, batch)
        } finally {
          timing.batchSeconds = seconds(began)
        }
      }
      const began = performance.now()
      try {
        for (const key of keys) {
          if (!batch.includes(key)) {
            await classify(target, [key])
          }
        }
      } finally {
        timing.singleSeconds = seconds(began)
      }
    }
  } finally {
    const totalSeconds = seconds(started)
    const characters = new Map<
      string,
      {page: string; id: string; desc: string; route: string[]}
    >()
    for (const target of pages.values()) {
      const path = route(start, target.fingerprint)
      if (!path) {
        continue
      }
      for (const {id, desc, typed} of target.keys) {
        if (
          typed !== undefined &&
          isCharacter(typed) &&
          !characters.has(typed)
        ) {
          characters.set(typed, {
            page: target.fingerprint,
            id,
            desc,
            route: path.map((edge) => edge.id),
          })
        }
      }
    }
    const save = (name: string, data: unknown) =>
      writeFileSync(`${out}/${name}.json`, JSON.stringify(data, null, 2))
    save('classified', {
      start,
      pages: [...pages.values()].map(({fingerprint, name, keys}) => ({
        fingerprint,
        name,
        keys,
      })),
      characters: Object.fromEntries(characters),
    })
    save('timing', {singleOnly, totalSeconds, taps, pages: timings})
    phase(`Gboard ${lang}: ${totalSeconds.toFixed(2)}s over ${taps} taps`)
  }
}, 3_600_000)
