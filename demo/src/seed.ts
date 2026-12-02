import type {Seed} from './value.ts'

/** One run of text in the first block, with the marks of `MARK_DEFS` or `strong`. */
export type Run = {text: string; marks: string[]}

/** The first block's annotations: the `link` seed links `docs`. */
export const MARK_DEFS = [
  {_type: 'link', _key: 'docs', href: 'https://www.portabletext.org/'},
]

const SEEDS: Record<Seed, Run[]> = {
  x: [{text: 'x', marks: []}],
  word: [{text: 'helloworld', marks: []}],
  bold: [
    {text: 'plain ', marks: []},
    {text: 'bold', marks: ['strong']},
    {text: ' plain', marks: []},
  ],
  link: [
    {text: 'Read ', marks: []},
    {text: 'docs', marks: ['docs']},
  ],
}

/**
 * The first block's runs from the page's `seed` search param, which the scenarios set through
 * `runOnDevice`'s `page` option. Without it the block is empty.
 */
export function initialRuns(): Run[] {
  const seed = new URLSearchParams(location.search).get('seed')
  if (seed === null) {
    return [{text: '', marks: []}]
  }
  if (!(seed in SEEDS)) {
    throw new Error(`Unknown seed: ${seed}`)
  }
  return SEEDS[seed as Seed]
}

/**
 * The run index and offset in it for a character offset in the block. An offset on a boundary between
 * two runs lands at the end of the earlier run, so offset 10 in the bold seed sits at the end of `bold`.
 */
export function locate(
  lengths: number[],
  offset: number,
): {index: number; offset: number} {
  let left = offset
  for (const [index, length] of lengths.entries()) {
    if (left <= length) {
      return {index, offset: left}
    }
    left -= length
  }
  throw new Error(
    `Offset ${offset} is past the block's ${lengths.reduce((a, b) => a + b, 0)} characters`,
  )
}

export function caretOffset(args: unknown): number {
  const offset =
    typeof args === 'object' && args !== null && 'offset' in args
      ? args.offset
      : undefined
  if (typeof offset !== 'number') {
    throw new Error(`caret takes {offset: number}, got ${JSON.stringify(args)}`)
  }
  return offset
}

/** Two animation frames, so the editor has rendered and synced the DOM selection. */
export function settle(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )
}
