import {randomUUID} from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {dirname} from 'node:path'

export type Key = {id: string; label: string; slot: number}
type Observation = {page: string; text: string}
type Effect =
  | {effect: 'types'; typed: string}
  | {effect: 'edge'; to: string[]}
  | {effect: 'inert'}
export type ClassifiedKey = Key & Effect
export type KeyPage = {id: string; name: string; keys: ClassifiedKey[]}
export type KeyMap = {pages: KeyPage[]; start?: string; cacheFile?: string}

export interface KeyboardWalkBackend {
  read(): Promise<{keys: Key[]; text: string; name: string}>
  tap(key: Key): Promise<void>
  clear(): Promise<void>
  reset(): Promise<void>
}

export function pageIdentity(keys: Key[]): string {
  return JSON.stringify(
    keys.map(({id, label, slot}) => JSON.stringify([id, label, slot])).sort(),
  )
}

export async function classifyKey(
  source: string,
  tap: () => Promise<Observation>,
): Promise<Effect> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const {page, text} = await tap()
    if (text) {
      return {effect: 'types', typed: text}
    }
    if (page !== source) {
      return {effect: 'edge', to: [page]}
    }
  }
  return {effect: 'inert'}
}

function route(
  pages: KeyPage[],
  from: string,
  goal: (page: KeyPage) => ClassifiedKey[] | undefined,
  tried: Set<string>,
): ClassifiedKey[] | undefined {
  const byId = new Map(pages.map((page) => [page.id, page]))
  const paths = new Map<string, ClassifiedKey[]>([[from, []]])
  for (const [id, path] of paths) {
    const page = byId.get(id)
    if (!page) {
      continue
    }
    const end = goal(page)
    if (end) {
      return [...path, ...end]
    }
    for (const key of page.keys) {
      if (key.effect !== 'edge' || tried.has(edgeId(id, key))) {
        continue
      }
      for (const destination of key.to) {
        if (!paths.has(destination)) {
          paths.set(destination, [...path, key])
        }
      }
    }
  }
}

function edgeId(page: string, key: Key): string {
  return JSON.stringify([page, key.id, key.label, key.slot])
}

export function routeToPage(
  pages: KeyPage[],
  from: string,
  matches: (page: KeyPage) => boolean,
  tried = new Set<string>(),
): ClassifiedKey[] | undefined {
  return route(pages, from, (page) => (matches(page) ? [] : undefined), tried)
}

export class KeyUnavailableError extends Error {}

export function requireCharacters(
  pages: KeyPage[],
  characters: string[],
): void {
  const available = new Set(
    pages.flatMap(({keys}) =>
      keys.flatMap((key) =>
        key.effect === 'types'
          ? [key.typed, key.typed.replaceAll('\u00a0', ' ')]
          : [],
      ),
    ),
  )
  for (const character of characters) {
    if (!available.has(character)) {
      throw new KeyUnavailableError(
        `Gboard has no key for ${JSON.stringify(character)}. Pages searched include ${pages.map(({name}) => name).join(', ')}.`,
      )
    }
  }
}

export function routeToCharacter(
  pages: KeyPage[],
  from: string,
  character: string,
  tried = new Set<string>(),
): ClassifiedKey[] {
  const path = route(
    pages,
    from,
    (page) => {
      const key = page.keys.find(
        (key) =>
          key.effect === 'types' &&
          (key.typed === character ||
            key.typed.replaceAll('\u00a0', ' ') === character),
      )
      return key && [key]
    },
    tried,
  )
  if (path) {
    return path
  }
  const searched = pages.map(({name}) => name).join(', ')
  throw new KeyUnavailableError(
    `Gboard cannot reach ${JSON.stringify(character)} from the current keyboard page. Pages searched include ${searched}.`,
  )
}

export async function followKeyRoute(
  start: string,
  plan: (page: string, tried: Set<string>) => ClassifiedKey[] | undefined,
  tap: (key: ClassifiedKey) => Promise<string>,
): Promise<string> {
  const tried = new Set<string>()
  let page = start
  for (;;) {
    const [next] = plan(page, tried) ?? []
    if (!next) {
      return page
    }
    tried.add(edgeId(page, next))
    page = await tap(next)
    if (next.effect === 'types') {
      return page
    }
  }
}

export async function walkKeyboard(
  backend: KeyboardWalkBackend,
): Promise<KeyMap> {
  const pages = new Map<string, KeyPage & {pending: Key[]}>()
  let taps = 0
  async function read() {
    const {keys, text, name} = await backend.read()
    const id = pageIdentity(keys)
    if (!text && !pages.has(id)) {
      pages.set(id, {id, name, keys: [], pending: keys})
    }
    return {page: id, text}
  }
  let live = await read()
  const start = live.page
  if (live.text) {
    throw new Error('Gboard key discovery needs an empty field.')
  }
  async function tap(key: Key) {
    if (++taps > 1500) {
      throw new Error('Gboard key discovery exceeded 1500 taps.')
    }
    await backend.tap(key)
    live = await read()
    return live
  }
  async function go(target: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await backend.reset()
        live = await read()
      }
      const landing = await followKeyRoute(
        live.page,
        (page, tried) =>
          routeToPage(
            [...pages.values()],
            page,
            (end) => end.id === target,
            tried,
          ),
        async (edge) => {
          const {text, page} = await tap(edge)
          if (text) {
            throw new Error(
              `Gboard typed ${JSON.stringify(text)} while checking the ${edge.label} switch.`,
            )
          }
          if (edge.effect === 'edge' && !edge.to.includes(page)) {
            edge.to.push(page)
          }
          return page
        },
      )
      if (landing === target) {
        return true
      }
    }
    return false
  }
  while (true) {
    const current = pages.get(live.page)!
    const candidates = [
      current,
      ...[...pages.values()].filter((page) => page !== current),
    ]
    let progressed = false
    for (const target of candidates) {
      if (!target.pending.length || !(await go(target.id))) {
        continue
      }
      const key = target.pending.shift()!
      const effect = await classifyKey(target.id, () => tap(key))
      target.keys.push({...key, ...effect})
      if (live.text) {
        await backend.clear()
        live = await read()
        if (live.text) {
          throw new Error('Gboard key discovery could not clear its field.')
        }
      }
      progressed = true
      break
    }
    if (!progressed) {
      const remaining = [...pages.values()].filter(
        (page) => page.pending.length,
      )
      if (remaining.length) {
        throw new Error(
          `Gboard key discovery could not return to ${remaining.map((page) => page.name).join(', ')}.`,
        )
      }
      await go(start)
      return {
        start,
        pages: [...pages.values()].map(({id, name, keys}) => ({
          id,
          name,
          keys,
        })),
      }
    }
  }
}

export function readKeyMap(file: string): KeyMap | undefined {
  try {
    const map = JSON.parse(readFileSync(file, 'utf8')) as KeyMap | null
    return map &&
      Array.isArray(map.pages) &&
      map.pages.length > 0 &&
      map.pages.every(
        (page) =>
          page && typeof page.id === 'string' && Array.isArray(page.keys),
      )
      ? map
      : undefined
  } catch (error) {
    if (
      error instanceof SyntaxError ||
      (error as NodeJS.ErrnoException).code === 'ENOENT'
    ) {
      return undefined
    }
    throw error
  }
}

export function writeKeyMap(file: string, map: KeyMap): void {
  mkdirSync(dirname(file), {recursive: true})
  const temporary = `${file}.${randomUUID()}`
  try {
    writeFileSync(temporary, JSON.stringify(map))
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, {force: true})
  }
}

export class StaleKeyMapError extends Error {}

export function verifyTyped(
  expected: string,
  actual: string,
  invalidate: () => void,
): void {
  if (actual && actual !== expected) {
    invalidate()
    throw new StaleKeyMapError(
      `Gboard key map out of date. Expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}. Run thumbjar again to rebuild the map.`,
    )
  }
}

export function invalidateKeyMap(file: string | undefined): void {
  if (file) {
    rmSync(file, {force: true})
  }
}
