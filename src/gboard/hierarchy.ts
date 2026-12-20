// Parse uiautomator XML hierarchy dumps. A strict little parser for the dump's shape: nested elements
// with quoted attributes and the five XML entities. Malformed input throws.

export type XmlNode = {
  tag: string
  attrs: Record<string, string>
  /** How many elements enclose this one. The document element is at 0. */
  depth: number
}

/** Map of content-desc, or text when that is empty, to bounds center for every node of `packageName`. First wins. */
export function packageKeys(
  xml: string,
  packageName: string,
): Map<string, [number, number]> {
  return nodeKeys(packageNodes(xml, packageName))
}

/** Map of each node's label to its center. First wins. */
export function nodeKeys(nodes: PackageNode[]): Map<string, [number, number]> {
  const keys = new Map<string, [number, number]>()
  for (const node of nodes) {
    if (!keys.has(node.label)) {
      keys.set(node.label, node.center)
    }
  }
  return keys
}

/** A labelled node of a package, its resource id without the package prefix and its bounds center. */
export type PackageNode = {
  label: string
  id: string
  center: [number, number]
}

/** Labelled nodes in document order. `resourceIds` also collects ids from unlabelled nodes. */
export function packageNodes(
  xml: string,
  packageName: string,
  resourceIds?: Set<string>,
): PackageNode[] {
  const nodes: PackageNode[] = []
  for (const node of parseXml(xml)) {
    if (node.tag !== 'node' || node.attrs.package !== packageName) {
      continue
    }
    if (node.attrs['resource-id']) {
      resourceIds?.add(node.attrs['resource-id'])
    }
    const label = node.attrs['content-desc'] || node.attrs.text
    if (!label) {
      continue
    }
    const [left, top, right, bottom] = nodeBounds(node)
    nodes.push({
      label,
      id: (node.attrs['resource-id'] ?? '').replace(`${packageName}:id/`, ''),
      center: [Math.floor((left + right) / 2), Math.floor((top + bottom) / 2)],
    })
  }
  return nodes
}

/** A node's bounds, left, top, right and bottom. Malformed bounds throw. */
export function nodeBounds(node: XmlNode): [number, number, number, number] {
  return node.attrs
    .bounds!.replaceAll('][', ',')
    .replace(/^[[\]]+|[[\]]+$/g, '')
    .split(',')
    .map((coordinate) => {
      if (!/^\s*[+-]?\d+\s*$/.test(coordinate)) {
        throw new Error(`invalid bounds ${node.attrs.bounds}`)
      }
      return Number(coordinate)
    }) as [number, number, number, number]
}

/** Every element in document order, with its depth. */
export function parseXml(xml: string): XmlNode[] {
  const nodes: XmlNode[] = []
  const stack: string[] = []
  let rootSeen = false
  const tag =
    /<(\?[\s\S]*?\?>|!--[\s\S]*?-->|\/([\w:.-]+)\s*>|([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>)/g
  let at = 0
  for (let match = tag.exec(xml); match; match = tag.exec(xml)) {
    if (xml.slice(at, match.index).includes('<')) {
      throw new Error(`malformed XML near offset ${at}`)
    }
    at = tag.lastIndex
    if (match[1]!.startsWith('?') || match[1]!.startsWith('!')) {
      continue
    }
    if (match[2]) {
      if (stack.pop() !== match[2]) {
        throw new Error(`mismatched </${match[2]}> at offset ${match.index}`)
      }
      continue
    }
    if (stack.length === 0 && rootSeen) {
      throw new Error('junk after document element')
    }
    rootSeen = true
    const attrs: Record<string, string> = {}
    for (const attribute of match[4]!.matchAll(
      /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    )) {
      attrs[attribute[1]!] = unescape(attribute[2] ?? attribute[3] ?? '')
    }
    nodes.push({tag: match[3]!, attrs, depth: stack.length})
    if (!match[5]) {
      stack.push(match[3]!)
    }
  }
  if (xml.slice(at).includes('<')) {
    throw new Error(`malformed XML near offset ${at}`)
  }
  if (!rootSeen) {
    throw new Error('no element found')
  }
  if (stack.length) {
    throw new Error(`unclosed <${stack.at(-1)}>`)
  }
  return nodes
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

// Literal tabs and newlines in an attribute value read as spaces, character references do not.
function unescape(value: string): string {
  return value
    .replace(/\r\n|[\t\n\r]/g, ' ')
    .replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
      if (name.startsWith('#x')) {
        return String.fromCodePoint(parseInt(name.slice(2), 16))
      }
      if (name.startsWith('#')) {
        return String.fromCodePoint(parseInt(name.slice(1), 10))
      }
      const entity = ENTITIES[name]
      if (entity === undefined) {
        throw new Error(`undefined entity ${whole}`)
      }
      return entity
    })
}
