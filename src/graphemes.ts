// Selections the page answers in UTF-16 offsets, counted in grapheme clusters as `Run` and step records count
// them.

import type {GraphemeSelection} from './steps.ts'

/** A field selection the bridge answered in UTF-16 offsets, in grapheme clusters; `null` outside the field. */
export function graphemeSelection(reply: unknown): GraphemeSelection | null {
  if (reply === null || typeof reply !== 'object') {
    return null
  }
  const {text, anchor, focus} = reply as {
    text: string | null
    anchor: number
    focus: number
  }
  return {
    anchor: graphemeOffset(text ?? '', anchor),
    focus: graphemeOffset(text ?? '', focus),
  }
}

const GRAPHEMES = new Intl.Segmenter(undefined, {granularity: 'grapheme'})

/** The number of grapheme clusters in `text` that start before the UTF-16 `offset`. */
export function graphemeOffset(text: string, offset: number): number {
  let clusters = 0
  for (const {index} of GRAPHEMES.segment(text)) {
    if (index >= offset) {
      break
    }
    clusters += 1
  }
  return clusters
}
