import type {ClientRect} from './caret-page.ts'
import {nodeBounds, type XmlNode} from './gboard/hierarchy.ts'

export type Cover = {by: 'keyboard' | 'menu'; rect: ClientRect}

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

export function iosCoverage(nodes: XmlNode[]): Cover[] {
  const covers: Cover[] = []
  const ancestors: XmlNode[] = []
  let shared: XmlNode[] | undefined
  for (const node of nodes) {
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
    ancestors.push(node)
  }
  const menu = shared?.at(-1)
  if (menu) {
    covers.push({by: 'menu', rect: iosBox(menu)})
  }
  return covers
}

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
