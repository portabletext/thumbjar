import {randomUUID} from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {basename, dirname, resolve} from 'node:path'
import {pyRepr} from './device/util.ts'

export type Key = {
  id: string
  label: string
  slot: number
  kind?: 'cell' | 'tab'
}
type Observation = {page: string; text: string}
type Effect =
  | {effect: 'types'; typed: string}
  | {effect: 'edge'; to: string[]}
  | {effect: 'inert'}
export type ClassifiedKey = Key & Effect
export type KeyPage = {id: string; name: string; keys: ClassifiedKey[]}
export type KeyMap = {
  pages: KeyPage[]
  keyboard: string
  layout: string
  runtime?: string
  deviceType?: string
  panelComplete?: boolean
  cacheFile?: string
}

export interface KeyboardWalkBackend {
  read(): Promise<{
    keys: Key[]
    text: string
    name: string
    scrollable?: boolean
  }>
  tap(key: Key): Promise<void>
  clear(): Promise<void>
  reset(): Promise<void>
  advance?(): Promise<boolean>
  matchesWanted?(key: Key, character: string): boolean
}

export function pageIdentity(keys: Key[]): string {
  return JSON.stringify(
    keys
      // Scrolling changes which cells are visible, while the tab remains the same page.
      .filter(({kind}) => kind !== 'cell')
      .map(({id, label, slot}) => JSON.stringify([id, label, slot]))
      .sort(),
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

/**
 * A character the keyboard has no key for, on any page the backend mapped. The case is skipped rather
 * than failed: `driveSteps` turns it into the test's skip note.
 */
export class KeylessCharacterError extends KeyUnavailableError {
  readonly character: string
  /** The pages the backend searched, which the note names. */
  readonly searched: string[]
  constructor(character: string, searched: string[]) {
    super(keylessReason(character, searched))
    this.character = character
    this.searched = searched
  }
}

/**
 * Why a keyboard cannot type `character`, naming it, and the pages `searched` for it where they are worth
 * naming: Android searches the pages it can reach, while iOS maps the whole keyboard before the first test.
 */
export function keylessReason(character: string, searched?: string[]): string {
  return `${pyRepr(character)} has no key on any page thumbjar can see${
    searched === undefined
      ? ''
      : `. Pages searched: ${searched.join(', ') || 'none'}`
  }`
}

export type KeyWalkStrandedDetail = {
  currentPage: string
  pages: {
    id: string
    name: string
    observedKeys: number
    pendingKeys: string[]
    scrollable: boolean
    exhausted: boolean
  }[]
  edges: {from: string; label: string; to: string[]}[]
  goAttempts: {target: string; kind: 'route' | 'reset'; landing: string}[]
}

export class KeyWalkStrandedError extends Error {
  readonly detail: KeyWalkStrandedDetail
  constructor(detail: KeyWalkStrandedDetail) {
    super('Gboard key discovery could not return to its remaining pages.')
    this.detail = detail
  }
}

function typesCharacter(key: ClassifiedKey, character: string): boolean {
  return (
    key.effect === 'types' &&
    (key.typed === character ||
      key.typed.replaceAll('\u00a0', ' ') === character)
  )
}

export function hasCharacter(pages: KeyPage[], character: string): boolean {
  return pages.some(({keys}) =>
    keys.some((key) => typesCharacter(key, character)),
  )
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
      const key = page.keys.find((key) => typesCharacter(key, character))
      return key && [key]
    },
    tried,
  )
  if (path) {
    return path
  }
  throw new KeyUnavailableError(
    `The key map cannot reach ${JSON.stringify(character)} from the current keyboard page.`,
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
  options: {
    defer?: (key: Key) => boolean
    known?: KeyPage[]
    wanted?: string[]
    pause?: () => Promise<void>
    savePartial?: (pages: KeyPage[], visited: string[]) => void
  } = {},
): Promise<Pick<KeyMap, 'pages' | 'panelComplete'>> {
  const pages = new Map<
    string,
    KeyPage & {pending: Key[]; scrollable?: boolean}
  >(
    options.known?.map((page) => [
      page.id,
      {...structuredClone(page), pending: []},
    ]),
  )
  const unvisited = new Set(pages.keys())
  const exhausted = new Set<string>()
  const visited = new Set<string>()
  const identity = (key: Key) => JSON.stringify([key.id, key.label, key.slot])
  let taps = 0
  let views = 0
  // A tree read in the middle of a Shift transition can show the new keys with
  // the old modifier indicator, inventing a hybrid page thumbjar cannot reach.
  // Require two consecutive reads to agree on page identity before registering
  // it or returning it as an edge destination.
  const SETTLE_READS = 5
  async function read() {
    const trail: {name: string; id: string}[] = []
    for (let attempt = 0; attempt < SETTLE_READS; attempt++) {
      if (attempt) {
        await options.pause?.()
      }
      const {keys, text, name, scrollable} = await backend.read()
      const id = pageIdentity(keys)
      visited.add(name)
      if (text) {
        return {page: id, text}
      }
      if (trail.at(-1)?.id === id) {
        const page = pages.get(id) ?? {id, name, keys: [], pending: []}
        unvisited.delete(id)
        if (scrollable) {
          page.scrollable = true
        }
        const seen = new Set([...page.keys, ...page.pending].map(identity))
        page.pending.push(
          ...keys.filter(
            (key) => !seen.has(identity(key)) && !options.defer?.(key),
          ),
        )
        pages.set(id, page)
        return {page: id, text: ''}
      }
      trail.push({name, id})
    }
    const last = trail
      .slice(-2)
      .map(({name, id}) => `${JSON.stringify(name)} ${id}`)
      .join(' then ')
    throw new Error(
      `Gboard key discovery could not settle on a page identity after ${SETTLE_READS} reads; last two: ${last}.`,
    )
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
    const source = live.page
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) {
        await options.pause?.()
      }
      live = await read()
      if (live.text || live.page !== source) {
        break
      }
    }
    return live
  }
  let goAttempts: KeyWalkStrandedDetail['goAttempts'] = []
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
          const liveSource = live.page
          let observed = await tap(edge)
          if (observed.page === liveSource && !observed.text) {
            observed = await tap(edge)
          }
          const {text, page} = observed
          if (text) {
            throw new Error(
              `The keyboard typed ${JSON.stringify(text)} while checking the ${edge.label} switch.`,
            )
          }
          if (
            edge.effect === 'edge' &&
            page !== liveSource &&
            !edge.to.includes(page)
          ) {
            edge.to.push(page)
          }
          return page
        },
      )
      try { (await import('node:fs')).appendFileSync(`${process.env.GITHUB_WORKSPACE ?? process.cwd()}/e2e/out/walk/walk.log`, `${Date.now()} P5 go target=${pages.get(target)?.name}#${target.length}:${target.slice(0, 60)} attempt=${attempt} landing=${pages.get(landing)?.name}#${landing.length}:${landing.slice(0, 60)} same=${landing === target} diff=${(() => { try { const A = new Set(JSON.parse(target) as string[]), B = new Set(JSON.parse(landing) as string[]); return JSON.stringify({onlyTarget: [...A].filter((x) => !B.has(x)), onlyLanding: [...B].filter((x) => !A.has(x))}) } catch (e) { return String(e) } })()} live=${live.page === landing} text=${JSON.stringify(live.text)}\n`) } catch {}
      goAttempts.push({
        target,
        kind: attempt === 0 ? 'route' : 'reset',
        landing,
      })
      if (landing === target) {
        return true
      }
    }
    return false
  }
  let complete = false
  try {
    while (
      !options.wanted?.every((character) =>
        hasCharacter([...pages.values()], character),
      )
    ) {
      const current = pages.get(live.page)
      const candidates = [...pages.values()].sort(
        (a, b) => Number(b === current) - Number(a === current),
      )
      const canScroll = (page: (typeof candidates)[number]) =>
        page.scrollable && !exhausted.has(page.id)
      const hasWork = (page: (typeof candidates)[number]) =>
        page.pending.length || canScroll(page) || unvisited.has(page.id)
      goAttempts = []
      let target: (typeof candidates)[number] | undefined
      for (const candidate of candidates) {
        if (hasWork(candidate) && (await go(candidate.id))) {
          target = candidate
          break
        }
      }
      if (!target) {
        if (pages.size !== candidates.length) {
          continue
        }
        if (candidates.some(hasWork)) {
          throw new KeyWalkStrandedError({
            currentPage: live.page,
            pages: [...pages.values()].map((page) => ({
              id: page.id,
              name: page.name,
              observedKeys: page.keys.length,
              pendingKeys: page.pending.map(({label}) => label),
              scrollable: Boolean(page.scrollable),
              exhausted: exhausted.has(page.id),
            })),
            edges: [...pages.values()].flatMap((page) =>
              page.keys
                .filter((key) => key.effect === 'edge')
                .map((key) => ({
                  from: page.id,
                  label: key.label,
                  to: [...key.to],
                })),
            ),
            goAttempts,
          })
        }
        complete = true
        break
      }
      // Labels guide the probe order. Only observed text can satisfy a lookup.
      const preferred =
        target.pending[0]?.kind === 'cell'
          ? target.pending.findIndex((key) =>
              options.wanted?.some(
                (character) =>
                  backend.matchesWanted?.(key, character) &&
                  !hasCharacter([...pages.values()], character),
              ),
            )
          : -1
      const index = preferred < 0 ? 0 : preferred
      const key = target.pending[index]
      if ((!key || key.kind === 'tab') && canScroll(target)) {
        if (await backend.advance?.()) {
          if (++views > 1500) {
            throw new Error('Gboard key discovery exceeded 1500 grid views.')
          }
          live = await read()
          continue
        }
        exhausted.add(target.id)
      }
      if (!key) {
        continue
      }
      const effect = await classifyKey(target.id, () => tap(key))
      target.pending.splice(index, 1)
      target.keys.push({...key, ...effect})
      if (live.text) {
        await backend.clear()
        live = await read()
        if (live.text) {
          throw new Error('Gboard key discovery could not clear its field.')
        }
      }
    }
    await restoreStart()
  } catch (error) {
    options.savePartial?.(snapshot(), [...visited])
    await restoreStart().catch(() => {})
    throw error
  }
  return {
    pages: snapshot(),
    ...(options.wanted && {panelComplete: complete}),
  }

  function snapshot() {
    return [...pages.values()].map(({id, name, keys}) => ({id, name, keys}))
  }

  async function restoreStart() {
    if (live.text) {
      await backend.clear()
      live = await read()
    }
    if (!(await go(start))) {
      throw new Error(
        'Gboard key discovery could not return to its start page.',
      )
    }
  }
}

export function graphemes(text: string): string[] {
  return Array.from(new Intl.Segmenter().segment(text), ({segment}) => segment)
}

/**
 * Read keydowns separately from text and `beforeinput`: a key can reach the page without inserting
 * anything. Each list's length marks its own cut before the tap. `null` while the page is not connected.
 */
export const READ_TAP_INPUT = `(() => {
  if (window.__thumbjar === undefined) return null
  const {text, events} = window.__thumbjar.state()
  return {
    text,
    events: events.filter(event => event.type === 'beforeinput').map(({inputType, data}) => ({inputType, data})),
    keydowns: events.filter(event => event.type === 'keydown').map(({key, keyCode, isComposing}) => ({key, keyCode, isComposing}))
  }
})()`

export type TapInput = {
  text: string | null
  events: {inputType: string; data: string | null}[]
  keydowns: {
    key: string | null
    keyCode: number | null
    isComposing: boolean | null
  }[]
}

/** Only the literal key identifies the character, even during composition or with keyCode 229. */
export function receivedKeySince(
  before: TapInput,
  after: TapInput,
  expected: string,
): boolean {
  const character = expected.replaceAll('\u00a0', ' ')
  return after.keydowns
    .slice(before.keydowns.length)
    .some(
      ({key}) =>
        key !== 'Process' &&
        key !== 'Unidentified' &&
        key?.replaceAll('\u00a0', ' ') === character,
    )
}

/** A delivered tap with no insertion completes the step only if every character was tapped. */
export function finishDroppedTap(key: string, rest: string[]): void {
  if (rest.length) {
    throw new Error(
      `The page received ${JSON.stringify(key)} but recorded no input for it. Did not type ${JSON.stringify(rest.join(''))}.`,
    )
  }
}

/** What one tap typed, from the `beforeinput` data it raised, else from how the field's text changed. */
export function typedSince(before: TapInput, after: TapInput): string {
  // Read what the keyboard sent before the editor could replace or cancel it.
  const event = after.events
    .slice(before.events.length)
    .findLast(({data}) => data)
  const previous = before.events.at(-1)
  if (event?.data) {
    if (
      event.inputType === 'insertCompositionText' &&
      previous?.inputType === 'insertCompositionText' &&
      event.data.startsWith(previous.data ?? '')
    ) {
      return event.data.slice(previous.data?.length ?? 0)
    }
    return event.data
  }

  const oldText = before.text ?? ''
  const newText = after.text ?? ''
  let start = 0
  while (start < oldText.length && oldText[start] === newText[start]) {
    start++
  }
  let oldEnd = oldText.length
  let newEnd = newText.length
  while (
    oldEnd > start &&
    newEnd > start &&
    oldText[oldEnd - 1] === newText[newEnd - 1]
  ) {
    oldEnd--
    newEnd--
  }
  return newText.slice(start, newEnd)
}

export function readKeyMap(file: string): KeyMap | undefined {
  try {
    const map = JSON.parse(readFileSync(file, 'utf8')) as KeyMap | null
    return map &&
      typeof map.keyboard === 'string' &&
      typeof map.layout === 'string' &&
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
  if (actual !== expected) {
    invalidate()
    throw new StaleKeyMapError(
      `Key map out of date. Expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}. Run thumbjar again to rebuild the map.`,
    )
  }
}

export function isKeyMapCache(file: string, directory: string): boolean {
  return (
    dirname(resolve(file)) === resolve(directory) &&
    /^[\w.-]+\.thumbjar-keys-v\d+-[\w.%!~*'()-]+\.json$/.test(basename(file))
  )
}

export function invalidateKeyMap(
  file: string | undefined,
  directory: string,
): void {
  if (file && isKeyMapCache(file, directory)) {
    rmSync(file, {force: true})
  }
}
