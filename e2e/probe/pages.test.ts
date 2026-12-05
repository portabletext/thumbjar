import {execFile} from 'node:child_process'
import {mkdirSync, writeFileSync} from 'node:fs'
import {promisify} from 'node:util'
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
const segmenter = new Intl.Segmenter()
const isCharacter = (text: string) => [...segmenter.segment(text)].length === 1

type KeyNode = {id: string; desc: string; center: [number, number]}

const execFileAsync = promisify(execFile)
const shotThreshold = {channelDelta: 12, differingPixels: 64}
type Bounds = ReturnType<typeof nodeBounds>
type Reference = {bounds: Bounds; pixels: Buffer}

function keyboardBounds(xml: string): Bounds {
  const nodes = parseXml(xml)
  const holder = nodes.find(
    (node) => node.attrs['resource-id'] === `${ID}keyboard_holder`,
  )
  if (!holder) {
    throw new Error('Gboard hierarchy has no keyboard holder')
  }
  const bounds = nodeBounds(holder)
  // The rich symbol category tabs are in the body, below this header.
  for (const node of nodes) {
    const id = node.attrs['resource-id']
    if (
      id === `${ID}keyboard_header_view_holder` ||
      id === `${ID}softkey_holder_fixed_candidates`
    ) {
      bounds[1] = Math.max(bounds[1], nodeBounds(node)[3])
    }
  }
  return bounds
}

function crop(raw: Buffer, [left, top, right, bottom]: Bounds): Buffer {
  if (raw.length < 12) {
    throw new Error('Missing raw screencap header')
  }
  const width = raw.readUInt32LE(0)
  const height = raw.readUInt32LE(4)
  const format = raw.readUInt32LE(8)
  // Android RGBA_8888 and RGBX_8888 both store RGB in the first three bytes.
  const stride = width * 4
  const header = raw.length - stride * height
  // Newer Android versions include a dataspace word after the pixel format.
  if (
    (format !== 1 && format !== 2) ||
    (header !== 12 && header !== 16) ||
    left < 0 ||
    top < 0 ||
    right > width ||
    bottom > height ||
    right <= left ||
    bottom <= top
  ) {
    throw new Error(
      `Invalid screencap format or keyboard crop (${width}x${height}, format ${format}, bounds ${[left, top, right, bottom]})`,
    )
  }
  const rowBytes = (right - left) * 4
  const pixels = Buffer.allocUnsafe(rowBytes * (bottom - top))
  for (let row = top; row < bottom; row++) {
    const offset = header + row * stride + left * 4
    raw.copy(pixels, (row - top) * rowBytes, offset, offset + rowBytes)
  }
  return pixels
}

function sameGrid(a: Reference, b: Reference): boolean {
  if (!a.bounds.every((coordinate, index) => coordinate === b.bounds[index])) {
    return false
  }
  if (a.pixels.equals(b.pixels)) {
    return true
  }
  let different = 0
  for (let i = 0; i < a.pixels.length; i += 4) {
    if (
      (Math.abs(a.pixels[i]! - b.pixels[i]!) > shotThreshold.channelDelta ||
        Math.abs(a.pixels[i + 1]! - b.pixels[i + 1]!) >
          shotThreshold.channelDelta ||
        Math.abs(a.pixels[i + 2]! - b.pixels[i + 2]!) >
          shotThreshold.channelDelta) &&
      ++different > shotThreshold.differingPixels
    ) {
      return false
    }
  }
  return true
}

const keyIds = (nodes: KeyNode[]) =>
  [...new Set(nodes.filter(({id}) => !isHeader(id)).map(({id}) => id))]
    .sort()
    .join('|')

const fieldText = async () => {
  const state = (await cdpEval('window.__state()')) as {text: string | null}
  return state.text ?? ''
}

const seconds = (since: number) => (performance.now() - since) / 1000

async function keyboard(device: Device, recordDump: (seconds: number) => void) {
  // Emoji and other non-letter panels can lack a space key.
  for (let attempt = 0; attempt < 6; attempt++) {
    const started = performance.now()
    const xml = await device
      .dumpHierarchy()
      .finally(() => recordDump(seconds(started)))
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
  reference?: Reference
}
type ClassifiedKey = Pick<KeyNode, 'id' | 'desc'> & {
  effect: 'types' | 'edge' | 'inert'
  typed?: string
  to?: string[]
}
type Page = {
  fingerprint: string
  name: string
  nodes: KeyNode[]
  keys: Map<KeyNode, ClassifiedKey>
  ids: string
  reference?: Reference
}

async function settled(
  device: Device,
  recordDump: (seconds: number) => void,
): Promise<Reading> {
  let previous: Reading | undefined
  for (let attempt = 0; attempt < 8; attempt++) {
    const dump = await keyboard(device, recordDump)
    const current = {
      ...dump,
      fingerprint: fingerprint(dump.nodes),
      text: await fieldText(),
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
  const detect = process.env.PROBE_DETECT ?? 'dump'
  if (detect !== 'dump' && detect !== 'shot') {
    throw new Error(`Invalid PROBE_DETECT: ${detect}`)
  }
  const {keyboard: lang, page} = inject('thumbjar')!
  const out = `${inject('thumbjarOutDir') ?? 'out'}/probe-pages-${lang}`
  mkdirSync(out, {recursive: true})
  const pages = new Map<string, Page>()
  const queued = new Set<string>()
  const timings = new Map<
    string,
    {
      taps: number
      dumpSeconds: number
      shotSeconds: number
      otherSeconds: number
    }
  >()
  const open = () =>
    openKeyboard(
      'probe',
      {url: pageUrl(page, pagePort()), out},
      () => Device.connect(),
      {},
    )
  let device = await open()
  const started = performance.now()
  let taps = 0
  let dumpSeconds = 0
  let shotSeconds = 0
  let falseChanges = 0
  let began = started
  const recordDump = (elapsed: number) => {
    dumpSeconds += elapsed
  }

  async function settledShot(bounds: Bounds): Promise<Reference> {
    const began = performance.now()
    try {
      let previous: Buffer | undefined
      for (let attempt = 0; attempt < 8; attempt++) {
        await sleep(0.2)
        const {stdout} = await execFileAsync('adb', ['exec-out', 'screencap'], {
          encoding: 'buffer',
          maxBuffer: 64 * 1024 * 1024,
          timeout: 30_000,
        })
        const pixels = crop(stdout, bounds)
        if (previous?.equals(pixels)) {
          return {bounds, pixels}
        }
        previous = pixels
      }
      throw new Error('Gboard screenshot did not settle')
    } finally {
      shotSeconds += seconds(began)
    }
  }

  async function readShot(): Promise<Reading> {
    const dump = await keyboard(device, recordDump)
    const reference = await settledShot(keyboardBounds(dump.xml))
    const ids = keyIds(dump.nodes)
    const known = [...pages.values()].find(
      (page) =>
        page.ids === ids &&
        page.reference &&
        sameGrid(page.reference, reference),
    )
    return {
      ...dump,
      fingerprint: known?.fingerprint ?? `shot-${pages.size}`,
      reference,
      text: await fieldText(),
    }
  }

  const read = () =>
    detect === 'shot' ? readShot() : settled(device, recordDump)

  function remember(reading: Reading, via: string) {
    const {fingerprint: fp, xml, nodes} = reading
    if (!pages.has(fp)) {
      const slug = via.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 30)
      const name = `p${pages.size}-${slug}`
      pages.set(fp, {
        fingerprint: fp,
        name,
        nodes,
        keys: new Map(),
        ids: keyIds(nodes),
        ...(reading.reference && {reference: reading.reference}),
      })
      writeFileSync(`${out}/page-${name}.xml`, xml)
    }
  }

  function route(from: string, to: string): ClassifiedKey[] | undefined {
    const paths = new Map<string, ClassifiedKey[]>([[from, []]])
    for (const [at, path] of paths) {
      if (at === to) {
        return path
      }
      for (const key of pages.get(at)?.keys.values() ?? []) {
        if (key.effect !== 'edge') {
          continue
        }
        for (const destination of key.to ?? []) {
          if (!paths.has(destination)) {
            paths.set(destination, [...path, key])
          }
        }
      }
    }
    return undefined
  }

  async function tap(key: KeyNode) {
    if (taps >= 600) {
      throw new Error('Reached the 600 keyboard-tap limit')
    }
    const source = pages.get(live.fingerprint)!
    const {name} = source
    const timing = timings.get(name) ?? {
      taps: 0,
      dumpSeconds: 0,
      shotSeconds: 0,
      otherSeconds: 0,
    }
    timings.set(name, timing)
    taps++
    timing.taps++
    try {
      await device.click(...key.center)
      if (source.reference) {
        const shot = await settledShot(source.reference.bounds)
        if (sameGrid(source.reference, shot)) {
          return {...live, text: await fieldText()}
        }
        const reading = await readShot()
        if (reading.fingerprint === source.fingerprint) {
          falseChanges++
        }
        return reading
      }
      let reading = await read()
      while (reading.fingerprint !== live.fingerprint) {
        const confirmed = await read()
        if (
          confirmed.fingerprint === reading.fingerprint &&
          confirmed.text === reading.text
        ) {
          return confirmed
        }
        reading = confirmed
      }
      return reading
    } finally {
      timing.dumpSeconds += dumpSeconds
      timing.shotSeconds += shotSeconds
      timing.otherSeconds += seconds(began) - dumpSeconds - shotSeconds
      dumpSeconds = 0
      shotSeconds = 0
      began = performance.now()
    }
  }

  const clear = async () => {
    await cdpEval("window.__action('load', '')")
    return read()
  }
  let live: Reading
  let start = ''

  async function prepare(target: Page) {
    live = await clear()
    while (true) {
      remember(live, 'clear')
      let path = route(live.fingerprint, target.fingerprint)
      if (!path || live.text) {
        await adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
        device = await open()
        live = await clear()
        remember(live, 'reset')
        path = route(live.fingerprint, target.fingerprint)
      }
      if (!path || live.text) {
        throw new Error(
          `No recorded empty-field route to ${target.name} from ${pages.get(live.fingerprint)!.name}`,
        )
      }
      const [edge] = path
      if (!edge) {
        return
      }
      const key = live.nodes.find(
        ({id, desc}) => id === edge.id && desc === edge.desc,
      )!
      const source = pages.get(live.fingerprint)!
      live = await tap(key)
      if (live.fingerprint !== source.fingerprint) {
        remember(live, edge.desc || edge.id)
        if (!edge.to!.includes(live.fingerprint)) {
          edge.to!.push(live.fingerprint)
        }
        if (!live.text) {
          await exploreLanding(source, edge.id)
        }
      }
      if (live.text) {
        live = await clear()
      }
    }
  }

  const pageKeys = (target: Page) =>
    target.nodes.filter(({id}) => !isHeader(id) && !EXCLUDED.has(id))

  async function classify(target: Page, key: KeyNode) {
    await prepare(target)
    const node = live.nodes.find(
      ({id, desc, center}) =>
        id === key.id &&
        desc === key.desc &&
        center[0] === key.center[0] &&
        center[1] === key.center[1],
    )
    if (!node) {
      throw new Error(`Could not locate ${key.id} on ${target.name}`)
    }
    const before = live
    live = await tap(node)
    const landed = live.fingerprint
    const moved = landed !== before.fingerprint
    const typed = live.text !== before.text ? live.text : undefined
    const {id, desc} = key
    const effect = typed !== undefined ? 'types' : moved ? 'edge' : 'inert'
    remember(live, desc || id)
    target.keys.set(key, {
      id,
      desc,
      effect,
      ...(typed !== undefined ? {typed} : {}),
      ...(moved ? {to: [landed]} : {}),
    })
    if (effect === 'edge') {
      await exploreLanding(target, id)
    }
  }

  async function exploreLanding(target: Page, id: string) {
    const landed = live.fingerprint
    if (!queued.has(landed)) {
      queued.add(landed)
      const next = pages.get(landed)!
      // Test likely switches first. Their effects still come from individual taps.
      const priority = (candidate: KeyNode) => {
        if (candidate.id === id) {
          return 0
        }
        if (
          /^key_pos_(?:shift|switch_|back_to_|non_prime_category_)/.test(
            candidate.id,
          )
        ) {
          return 1
        }
        return isCharacter(candidate.desc) ? 3 : 2
      }
      const candidates = pageKeys(next).sort(
        (a, b) => priority(a) - priority(b),
      )
      for (const candidate of candidates) {
        if (route(landed, target.fingerprint)) {
          break
        }
        if (!next.keys.has(candidate)) {
          await classify(next, candidate)
        }
      }
    }
  }

  try {
    live = await clear()
    start = live.fingerprint
    remember(live, 'start')
    queued.add(start)
    for (const fp of queued) {
      const target = pages.get(fp)!
      for (const key of pageKeys(target)) {
        if (!target.keys.has(key)) {
          await classify(target, key)
        }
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
      for (const {id, desc, typed} of target.keys.values()) {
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
        keys: [...keys.values()],
      })),
      characters: Object.fromEntries(characters),
    })
    const perPage = [...timings].map(([name, timing]) => ({name, ...timing}))
    const totalDump = perPage.reduce(
      (sum, timing) => sum + timing.dumpSeconds,
      dumpSeconds,
    )
    const totalShot = perPage.reduce(
      (sum, timing) => sum + timing.shotSeconds,
      shotSeconds,
    )
    save('timing', {
      detect,
      ...(detect === 'shot' && {shotThreshold}),
      totalSeconds,
      taps,
      dumpSeconds: totalDump,
      shotSeconds: totalShot,
      otherSeconds: totalSeconds - totalDump - totalShot,
      pagesFound: pages.size,
      charactersFound: characters.size,
      falseChanges,
      pages: perPage,
    })
    phase(`Gboard ${lang}: ${totalSeconds.toFixed(2)}s over ${taps} taps`)
  }
}, 3_600_000)
