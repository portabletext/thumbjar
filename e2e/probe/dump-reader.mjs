// Scratch diagnosis probe for thumbjar#78: not for merge. Reads the key dump THUMBJAR_DUMP wrote:
// out/events.txt (`<n> <kind> <detail> <epoch ms>`) and out/xml/<n>[-<tag>].xml.

import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'

/** The keys of the keyboard's `UIKeyboardLayoutStar Preview` element, in document order, without padding. */
export function grid(xml) {
  const start = xml.indexOf('name="UIKeyboardLayoutStar Preview"')
  if (start < 0) {
    return []
  }
  const slice = xml.slice(start)
  const end = slice.indexOf('</XCUIElementTypeOther>')
  return [
    ...slice
      .slice(0, end < 0 ? undefined : end)
      .matchAll(/<XCUIElementType(?:Key|Button)\s([^>]*)\/?>/g),
  ]
    .map(([, attributes]) => {
      const number = (name) =>
        Number(attributes.match(`\\b${name}="(-?[\\d.]+)"`)?.[1])
      const x = number('x')
      const y = number('y')
      return {
        id: attributes.match(/\bname="([^"]*)"/)?.[1] ?? '',
        label: attributes.match(/\blabel="([^"]*)"/)?.[1] ?? '',
        // The point src/ios/key-map.ts taps, so a tap in events.txt can be matched to its key.
        center: [
          Math.floor(x + number('width') / 2),
          Math.floor(y + number('height') / 2),
        ],
      }
    })
    .filter(({id}) => id && !id.startsWith('Padding-'))
    .map((key) => ({...key, id: decode(key.id), label: decode(key.label)}))
}

/** The page name src/ios/key-map.ts would give these keys: its layout and page. */
export function pageName(keys) {
  const label = (id) => keys.find((key) => key.id === id)?.label
  const labels = new Set(keys.map(({label}) => label))
  const layout = labels.has('あ')
    ? 'kana'
    : [...'qwertyuiop'].every(
          (letter) => labels.has(letter) || labels.has(letter.toUpperCase()),
        )
      ? labels.has('ー')
        ? 'romaji'
        : 'english'
      : label('more') === '文字'
        ? 'romaji'
        : label('more') === 'letters'
          ? 'english'
          : 'unknown'
  const more = label('more')
  const page =
    more === '文字' || more === 'letters'
      ? label('shift') === '記号' || label('shift') === 'symbols'
        ? 'numbers'
        : 'symbols'
      : keys.some(({label}) => /^[A-Z]$/.test(label))
        ? 'uppercase'
        : 'letters'
  return `${layout} ${page}`
}

function decode(text) {
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

/** Keys and buttons that neither type nor move between pages, as `EXCLUDED` in src/ios/key-map.ts. */
const EXCLUDED = new Set([
  'delete',
  'Return',
  '次のキーボード',
  'Next keyboard',
  'dictation',
  '絵文字',
  'Emoji',
])

/** The space key of a grid: the one key between `more` and `Return` that is not excluded. */
export function spaceKey(keys) {
  const more = keys.findIndex(({id}) => id === 'more')
  const ret = keys.findIndex(({id}) => id === 'Return')
  const between =
    more < 0 || ret < more
      ? []
      : keys.slice(more + 1, ret).filter(({id}) => !EXCLUDED.has(id))
  return between.length === 1 ? between[0] : null
}

/** A keyboard page in one line: its first keys and its Return, enough to tell the pages apart. */
export function describe(keys) {
  if (!keys.length) {
    return 'no keyboard'
  }
  const ret = keys.find(({id}) => id === 'Return')
  return `${keys
    .slice(0, 6)
    .map(({label}) => label)
    .join(' ')}${ret ? ` … Return=${JSON.stringify(ret.label)}` : ''}`
}

/**
 * The dump's events, oldest first: `{n, kind, detail, at, xml}` where `xml` is the source file's path for a
 * `source` event. A dump that was never written gives an empty list.
 */
export function dumpEvents(directory) {
  const path = join(directory, 'events.txt')
  if (!existsSync(path)) {
    return []
  }
  const sources = new Map()
  const xmlDirectory = join(directory, 'xml')
  if (existsSync(xmlDirectory)) {
    for (const file of readdirSync(xmlDirectory)) {
      const number = Number(file.match(/^(\d+)/)?.[1])
      if (Number.isFinite(number)) {
        sources.set(number, join(xmlDirectory, file))
      }
    }
  }
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      // `<n> <kind> <detail with spaces> <epoch ms>`. The detail may be empty.
      const match = /^(\d+) (\S+) (.*?) ?(\d{10,})$/.exec(line)
      if (!match) {
        return []
      }
      const [, number, kind, detail, at] = match
      const n = Number(number)
      return [
        {
          n,
          kind,
          detail,
          at: Number(at),
          ...(kind === 'source' ? {xml: sources.get(n) ?? null} : {}),
        },
      ]
    })
}

/** The source of a `source` event, read from disk, or `null` when the file is missing. */
export function sourceOf(event) {
  return event?.xml && existsSync(event.xml)
    ? readFileSync(event.xml, 'utf8')
    : null
}
