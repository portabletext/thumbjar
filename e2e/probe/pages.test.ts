import {mkdirSync, writeFileSync} from 'node:fs'
import {inject, test} from 'vitest'
import {pagePort, pageUrl} from '../../src/device/page-url.ts'
import {Device} from '../../src/device/u2.ts'
import {sleep} from '../../src/device/util.ts'
import {nodeBounds, parseXml} from '../../src/gboard/hierarchy.ts'
import {openKeyboard} from '../../src/gboard/typing.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
const ID = `${GBOARD}:id/`
const SWITCH_ID =
  /^key_pos_(switch_to_symbol|back_to_prime|switch_hiragana_alphabet|shift|non_prime_category_\d+)$/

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
    if (nodes.some((node) => !node.id.startsWith('key_pos_header_'))) {
      return {xml, nodes}
    }
    await sleep(0.5)
  }
  throw new Error('Gboard hierarchy has no keyboard keys')
}

// The suggestion strip can change without a page change.
const fingerprint = (nodes: KeyNode[]) =>
  nodes
    .filter((node) => !node.id.startsWith('key_pos_header_'))
    .map((node) => `${node.id}=${node.desc}`)
    .sort()
    .join('|')

test('Record every reachable Gboard page', async () => {
  const {keyboard: lang, page} = inject('thumbjar')!
  const out = `${inject('thumbjarOutDir') ?? 'out'}/probe-pages-${lang}`
  mkdirSync(out, {recursive: true})
  const pageNodes = new Map<string, KeyNode[]>()
  const pageName = new Map<string, string>()
  const edges = new Map<string, Map<string, string>>()
  const observedEdges: Array<{from: string; id: string; to: string}> = []

  function remember(
    {xml, nodes}: Awaited<ReturnType<typeof keyboard>>,
    via: string,
  ) {
    const fp = fingerprint(nodes)
    if (!pageNodes.has(fp)) {
      const slug = via.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 30)
      const name = `p${pageNodes.size}-${slug}`
      writeFileSync(`${out}/page-${name}.xml`, xml)
      pageNodes.set(fp, nodes)
      pageName.set(fp, name)
      edges.set(fp, new Map())
    }
    return fp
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
    return nearestUntried === from
      ? untried(from)!.id
      : firstStep(nearestUntried)
  }

  const device = await openKeyboard(
    'probe',
    {url: pageUrl(page, pagePort()), out},
    () => Device.connect(),
    {},
  )
  let live = await keyboard(device)
  let fp = remember(live, 'start')
  let taps = 0

  async function follow(key: KeyNode) {
    taps++
    await device.click(...key.center)
    await sleep(0.8)
    live = await keyboard(device)
    const to = remember(live, key.desc || key.id)
    if (
      !observedEdges.some(
        (edge) => edge.from === fp && edge.id === key.id && edge.to === to,
      )
    ) {
      observedEdges.push({from: fp, id: key.id, to})
    }
    edges.get(fp)!.set(key.id, to)
    fp = to
  }

  // Try the original walk's return keys if the known graph gives no route.
  async function goHome(maxTaps: number) {
    const seen = new Set<string>()
    while (taps < maxTaps && !seen.has(fp)) {
      seen.add(fp)
      if (live.nodes.some((node) => node.id === 'key_pos_switch_to_symbol')) {
        return
      }
      const back = live.nodes.find(
        (node) =>
          node.id === 'key_pos_back_to_prime' ||
          node.id === 'key_pos_non_prime_category_0',
      )
      if (!back) {
        return
      }
      await follow(back)
    }
  }

  const untried = () =>
    [...pageNodes].flatMap(([from, nodes]) =>
      nodes
        .filter(
          (node) => SWITCH_ID.test(node.id) && !edges.get(from)!.has(node.id),
        )
        .map(({id}) => ({from, id})),
    )

  async function seek(want: (nodes: KeyNode[]) => unknown, maxTaps: number) {
    let wentHome = false
    while (taps < maxTaps && !want(live.nodes) && untried().length) {
      const id = plan(fp, want)
      const key = live.nodes.find((node) => node.id === id)
      if (key) {
        wentHome = false
        await follow(key)
      } else if (wentHome) {
        return
      } else {
        wentHome = true
        await goHome(Math.min(taps + 4, maxTaps))
      }
    }
  }

  try {
    await seek(() => undefined, 80)
    if (untried().length) {
      throw new Error(
        `Page walk stopped with ${untried().length} untried switches after ${taps} taps`,
      )
    }
  } finally {
    writeFileSync(
      `${out}/graph.json`,
      JSON.stringify(
        {
          pages: Object.fromEntries(pageName),
          edges: observedEdges,
        },
        null,
        2,
      ),
    )
  }
}, 600_000)
