// The editor's value as the scenarios assert on it, shared by the page (`seed.ts`) and the tests.

/** The page's starting content, `?seed=` in its URL. */
export type Seed = 'x' | 'word' | 'bold' | 'link'

/** One block of the editor's value: its style, list item, text, and spans with their mark names. */
export type BlockSummary = {
  style: string | null
  listItem: string | null
  text: string
  spans: {text: string; marks: string[]}[]
}

type Span = {text?: unknown; marks?: unknown}
type Block = {
  style?: unknown
  listItem?: unknown
  children?: unknown
  markDefs?: unknown
}

/**
 * The blocks of the editor value in `state`, the page's `getState` result `{value}`, with each
 * annotation's mark key replaced by its `_type`, such as `link`, since keys are generated.
 */
export function blocksOf(state: unknown): BlockSummary[] {
  const value =
    typeof state === 'object' && state !== null && 'value' in state
      ? state.value
      : undefined
  if (!Array.isArray(value)) {
    return []
  }
  return (value as Block[]).map((block) => {
    const types = new Map(
      (Array.isArray(block.markDefs) ? block.markDefs : []).map(
        (def: {_key: string; _type: string}) => [def._key, def._type],
      ),
    )
    const spans = (Array.isArray(block.children) ? block.children : []).map(
      (span: Span) => ({
        text: typeof span.text === 'string' ? span.text : '',
        marks: (Array.isArray(span.marks) ? span.marks : []).map(
          (mark: string) => types.get(mark) ?? mark,
        ),
      }),
    )
    return {
      style: typeof block.style === 'string' ? block.style : null,
      listItem: typeof block.listItem === 'string' ? block.listItem : null,
      text: spans.map((span) => span.text).join(''),
      spans,
    }
  })
}
