import type {Device} from '../device/u2.ts'
import {phase, pyRepr, sleep} from '../device/util.ts'
import {nodeBounds, parseXml} from './hierarchy.ts'

const GBOARD = 'com.google.android.inputmethod.latin'

/** A labelled key that a scrollable container of Gboard's cuts off at its top or bottom edge. */
export type CutOffKey = {
  label: string
  center: [number, number]
  edge: 'top' | 'bottom'
  /** How many pixels of the key's height the container hides, against its tallest key. */
  hidden: number
  container: [number, number, number, number]
}

/**
 * The keys a dump shows cut off by a scrollable container: each labelled Gboard node inside a container
 * marked `scrollable` that is shorter than the container's tallest key and touches its top or bottom edge.
 * The rest of such a key is scrolled out of view, as the bottom row of the 記号キーボード panel in
 * `ja-rich-symbols.xml`, and a tap on the sliver may miss it.
 */
export function cutOffKeys(xml: string): CutOffKey[] {
  const nodes = parseXml(xml)
    .filter((node) => node.tag === 'node' && node.attrs.package === GBOARD)
    .map((node) => ({
      label: node.attrs['content-desc'] || node.attrs.text || '',
      scrollable: node.attrs.scrollable === 'true',
      bounds: nodeBounds(node),
    }))
  const cut = new Map<string, CutOffKey>()
  for (const container of nodes.filter((node) => node.scrollable)) {
    const [left, top, right, bottom] = container.bounds
    const keys = nodes.filter(
      ({label, bounds}) =>
        label !== '' &&
        bounds[0] >= left &&
        bounds[1] >= top &&
        bounds[2] <= right &&
        bounds[3] <= bottom,
    )
    const tallest = Math.max(
      0,
      ...keys.map(({bounds}) => bounds[3] - bounds[1]),
    )
    for (const {label, bounds} of keys) {
      const height = bounds[3] - bounds[1]
      const edge =
        height >= tallest
          ? undefined
          : bounds[1] === top
            ? 'top'
            : bounds[3] === bottom
              ? 'bottom'
              : undefined
      if (edge === undefined) {
        continue
      }
      const center: [number, number] = [
        Math.floor((bounds[0] + bounds[2]) / 2),
        Math.floor((bounds[1] + bounds[3]) / 2),
      ]
      // A container inside another with the same keys, as the panel's grid in its pager, cuts them once.
      cut.set(`${label} ${center.join(',')}`, {
        label,
        center,
        edge,
        hidden: tallest - height,
        container: container.bounds,
      })
    }
  }
  return [...cut.values()]
}

/** A tab of a Gboard panel's tab strip, and whether the panel shows it. */
export type PanelTab = {
  label: string
  center: [number, number]
  selected: boolean
}

/** The id of the strip of tabs over the key grid of Gboard's rich symbol panel. */
const TAB_STRIP = `${GBOARD}:id/keyboard_expression_header_middle_element_container`

/**
 * The tabs a dump shows over a panel's key grid, in their order: each labelled Gboard node inside the tab
 * strip, the one marked `selected` the tab the grid shows. The 記号キーボード panel's tabs, 履歴 一般 括弧
 * 矢印 数学 数字 図形 in `ja-rich-symbols.xml`, each show other keys, and the panel opens on 履歴, the keys
 * typed last, once a key on it has typed (`ja-rich-symbols-history.xml`, the fail dump of a device run).
 */
export function panelTabs(xml: string): PanelTab[] {
  const nodes = parseXml(xml).filter(
    (node) => node.tag === 'node' && node.attrs.package === GBOARD,
  )
  const strip = nodes.find((node) => node.attrs['resource-id'] === TAB_STRIP)
  if (strip === undefined) {
    return []
  }
  const [left, top, right, bottom] = nodeBounds(strip)
  return nodes.flatMap((node) => {
    const label = node.attrs['content-desc'] || node.attrs.text || ''
    const bounds = nodeBounds(node)
    return label !== '' &&
      bounds[0] >= left &&
      bounds[1] >= top &&
      bounds[2] <= right &&
      bounds[3] <= bottom
      ? [
          {
            label,
            center: [
              Math.floor((bounds[0] + bounds[2]) / 2),
              Math.floor((bounds[1] + bounds[3]) / 2),
            ] as [number, number],
            selected: node.attrs.selected === 'true',
          },
        ]
      : []
  })
}

/**
 * Swipe `key`'s container to bring the key's hidden part into view: up for a key cut off at the bottom,
 * down for one cut off at the top. The swipe runs by the hidden part and half a key more, which covers the
 * distance a drag moves before it scrolls, and waits for the scroll to settle. Whether the key came into
 * full view is read off the next dump.
 */
export async function scrollIntoView(
  device: Device,
  key: CutOffKey,
): Promise<void> {
  const [left, top, right, bottom] = key.container
  const x = Math.floor((left + right) / 2)
  const middle = Math.floor((top + bottom) / 2)
  const half = Math.min(
    Math.ceil((key.hidden + key.hidden / 2) / 2),
    Math.floor((bottom - top) / 2) - 1,
  )
  phase(
    `scrolling ${pyRepr(key.label)} into view, cut off at the ${key.edge} of its container by ${key.hidden}px`,
  )
  if (key.edge === 'bottom') {
    await device.swipe(x, middle + half, x, middle - half, 0.4)
  } else {
    await device.swipe(x, middle - half, x, middle + half, 0.4)
  }
  await sleep(0.5)
}
