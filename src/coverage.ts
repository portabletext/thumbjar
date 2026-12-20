import type {ClientRect} from './caret-page.ts'
import {nodeBounds, type XmlNode} from './gboard/hierarchy.ts'

/** A native rectangle in screen units, and what it belongs to, that a finger on the page would land on instead. */
export type Cover = {by: 'keyboard' | 'menu'; rect: ClientRect}

/** The frame of an iOS hierarchy node in points. Throws when the node has no number for a coordinate. */
export function iosBox(node: XmlNode): ClientRect {
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => {
    const value = Number(node.attrs[name])
    if (node.attrs[name] === undefined || !Number.isFinite(value)) {
      throw new Error(
        `${node.tag} has no number in ${name}: ${String(node.attrs[name])}`,
      )
    }
    return value
  }) as [number, number, number, number]
  return {left: x, top: y, right: x + width, bottom: y + height}
}

/**
 * What the iOS keyboard and the edit menu cover, in screen points. The menu is the union of the frames of the
 * visible nodes under the highest ancestor its items reach through visible ancestors only, which takes in the
 * paging chevrons beside them and stops below the invisible host that fills the screen. Found by structure.
 */
export function iosCoverage(nodes: XmlNode[]): Cover[] {
  const covers: Cover[] = []
  const ancestors: number[] = []
  let shared: number[] | undefined
  for (const [index, node] of nodes.entries()) {
    ancestors.length = node.depth
    if (node.attrs.visible === 'true') {
      if (node.tag === 'XCUIElementTypeKeyboard') {
        covers.push({by: 'keyboard', rect: iosBox(node)})
      }
      if (node.tag === 'XCUIElementTypeMenuItem') {
        shared ??= ancestors.slice()
        while (
          shared.length &&
          shared.at(-1) !== ancestors[shared.length - 1]
        ) {
          shared.pop()
        }
      }
    }
    ancestors.push(index)
  }
  // Climb from the items' deepest common ancestor through visible ancestors only. The first invisible one is the
  // host that fills the screen, and above it the visible application would cover everything.
  let reach = shared?.length ?? 0
  while (reach > 1 && nodes[shared![reach - 2]!]!.attrs.visible === 'true') {
    reach--
  }
  const top = shared?.[reach - 1]
  if (top !== undefined) {
    const root = nodes[top]!
    let rect = iosBox(root)
    for (const node of nodes.slice(top + 1)) {
      if (node.depth <= root.depth) {
        break
      }
      if (node.attrs.visible === 'true') {
        const box = iosBox(node)
        rect = {
          left: Math.min(rect.left, box.left),
          top: Math.min(rect.top, box.top),
          right: Math.max(rect.right, box.right),
          bottom: Math.max(rect.bottom, box.bottom),
        }
      }
    }
    covers.push({by: 'menu', rect})
  }
  return covers
}

/**
 * What the Android selection popup and the active keyboard cover, in pixels: the popup container, and the union
 * of every non-empty frame of `ime`'s package.
 */
export function androidCoverage(nodes: XmlNode[], ime: string): Cover[] {
  const covers: Cover[] = []
  let keyboard: ClientRect | undefined
  for (const node of nodes) {
    const popup =
      node.attrs['resource-id'] === 'android:id/floating_popup_container'
    if (!popup && node.attrs.package !== ime) {
      continue
    }
    const [left, top, right, bottom] = nodeBounds(node)
    if (right <= left || bottom <= top) {
      continue
    }
    if (popup) {
      covers.push({by: 'menu', rect: {left, top, right, bottom}})
    }
    if (node.attrs.package === ime) {
      keyboard ??= {left, top, right, bottom}
      keyboard.left = Math.min(left, keyboard.left)
      keyboard.top = Math.min(top, keyboard.top)
      keyboard.right = Math.max(right, keyboard.right)
      keyboard.bottom = Math.max(bottom, keyboard.bottom)
    }
  }
  if (keyboard) {
    covers.push({by: 'keyboard', rect: keyboard})
  }
  return covers
}
