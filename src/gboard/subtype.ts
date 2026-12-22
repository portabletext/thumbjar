import {adb} from '../device/adb.ts'
import {composes} from '../keyboard.ts'

export const GBOARD = 'com.google.android.inputmethod.latin'

export async function enabledGboard() {
  const entries = (
    await adb(['shell', 'settings', 'get', 'secure', 'enabled_input_methods'])
  )
    .trim()
    .split(':')
  const index = entries.findIndex((entry) => entry.startsWith(`${GBOARD}/`))
  const [ime, ...hashes] = entries[index]?.split(';') ?? []
  return {entries, index, ime, hashes}
}

export function subtypeTag(dump: string, hash: string): string | undefined {
  const lines = dump
    .split(/\r?\n/)
    .filter(
      (line) => line.match(/\bmSubtypeHashCode=(-?\d+)(?=\s|$)/)?.[1] === hash,
    )
  const tag = lines
    .map((line) => line.match(/\bmSubtypeLanguageTag=([^\s=]+)/)?.[1])
    .find(Boolean)
  const locale = lines
    .map((line) => line.match(/\bmSubtypeLocale=([^\s=]+)/)?.[1])
    .find(Boolean)
  return (
    tag ??
    locale
      ?.replace(
        /^([a-z]{2,8})_([A-Z]{2}|[0-9]{3})_#([A-Z][a-z]{3})$/,
        '$1-$3-$2',
      )
      .replaceAll('_', '-')
  )
}

// Subtype records inside Gboard's own entry of the dump's Input Methods section.
// On Gboard 15 the manifest also lists unused languages. An explicit ID is a signal, not a guarantee.
export function registeredSubtypes(
  dump: string,
  ime: string | undefined,
): {hash: string; record: string}[] {
  const lines = dump.split(/\r?\n/)
  const indent = (line: string) => line.length - line.trimStart().length
  const found: {hash: string; record: string}[] = []
  for (let start = 0; start < lines.length; start++) {
    const header = lines[start]!
    if (!/^\s*InputMethod #\d+:\s*$/.test(header)) {
      continue
    }
    if (!ime || lines[start + 1]?.trim().split(/\s+/)[0] !== `mId=${ime}`) {
      continue
    }
    for (let index = start + 1; index < lines.length; index++) {
      const line = lines[index]!
      if (line.trim() !== '' && indent(line) <= indent(header)) {
        break
      }
      const record = lines[index + 1]
      if (!/^\s*InputMethodSubtype #\d+:\s*$/.test(line) || !record) {
        continue
      }
      const hash = record.match(/\bmSubtypeHashCode=(-?\d+)(?=\s|$)/)?.[1]
      const id = record.match(/\bmSubtypeId=(-?\d+)(?=\s|$)/)?.[1]
      if (
        hash !== undefined &&
        id !== undefined &&
        id !== '0' &&
        /\bmSubtypeMode=keyboard(?=\s|$)/.test(record)
      ) {
        found.push({hash, record})
      }
    }
  }
  return found
}

export function currentSubtype(dump: string): string | undefined {
  const hex = dump.match(
    /\bmCurrentSubtype=android\.view\.inputmethod\.InputMethodSubtype@([\da-f]+)/i,
  )?.[1]
  return hex === undefined ? undefined : String(Number.parseInt(hex, 16) | 0)
}

export function matchesKeyboard(
  tag: string | undefined,
  keyboard: string,
): boolean {
  if (!tag) {
    return false
  }
  try {
    const actual = new Intl.Locale(tag).maximize()
    const wanted = new Intl.Locale(keyboard)
    return (
      actual.region === wanted.region &&
      actual.baseName === wanted.maximize().baseName
    )
  } catch {
    return false
  }
}

export async function selectedGboardSubtype(timeout?: number): Promise<{
  tag: string | undefined
  hash: string | undefined
}> {
  const args = ['shell', 'dumpsys', 'input_method']
  const dump = await (timeout === undefined ? adb(args) : adb(args, timeout))
  const hash = currentSubtype(dump)
  return {hash, tag: hash === undefined ? undefined : subtypeTag(dump, hash)}
}

export async function selectGboardSubtype(
  ime: string,
  keyboard: string,
  hash: string,
  deadline: number,
): Promise<void> {
  await adb(['shell', 'ime', 'set', ime])
  await adb([
    'shell',
    'settings',
    'put',
    'secure',
    'selected_input_method_subtype',
    hash,
  ])
  let selected: Awaited<ReturnType<typeof selectedGboardSubtype>> = {
    hash: undefined,
    tag: undefined,
  }
  let secondsLeft = (deadline - performance.now()) / 1_000
  while (secondsLeft > 0) {
    selected = await selectedGboardSubtype(Math.min(30, secondsLeft))
    if (selected.hash === hash && matchesKeyboard(selected.tag, keyboard)) {
      return
    }
    secondsLeft = (deadline - performance.now()) / 1_000
  }
  throw new Error(
    `Gboard setup wanted ${keyboard} (${hash}), but Android selected ${describeSubtype(selected)}.`,
  )
}

export function describeSubtype({
  tag,
  hash,
}: {
  tag: string | undefined
  hash: string | undefined
}): string {
  return `${tag ?? 'unknown language'} (${hash ?? 'unknown hash'})`
}

export function chooseLayout(
  keyboard: string,
  tiles: {name: string; selected: boolean}[],
  layout?: string,
): string | undefined {
  const wanted = layout ?? (composes(keyboard) ? 'QWERTY' : undefined)
  if (wanted === undefined) {
    return tiles.find((tile) => tile.selected)?.name
  }
  const tile = tiles.find(
    ({name}) => name.toLowerCase() === wanted.toLowerCase(),
  )
  if (!tile) {
    throw new Error(
      `Unknown Gboard layout ${JSON.stringify(wanted)} for ${keyboard}. Available layouts: ${tiles.map(({name}) => name).join(', ') || '(none)'}.`,
    )
  }
  return tile.name
}
