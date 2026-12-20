// What the page's recorded events say about a composition, which both backends read: the keyboard writes
// into a composition and the page records when one starts and ends, so the event log is where a driver
// asks whether the field still holds a half-typed word.

/** Whether a composition is still open after `events`, the page's event log. */
export function composing(events: Array<{type: string}>): boolean {
  let open = false
  for (const event of events) {
    if (event.type === 'compositionstart') {
      open = true
    } else if (event.type === 'compositionend') {
      open = false
    }
  }
  return open
}

/**
 * How many events at `start` in the page's log still belong to the composition that closed just before
 * them: a `compositionend` that carries no data and leaves the field's text as the end before it left it,
 * which closes a composition already closed and so opens, writes and commits nothing of its own.
 *
 * iOS closes a composition twice when a candidate commits a word into an empty field: the second end
 * reaches the page a moment after the first, which can be after a reader has already read the page. A
 * reader that cut the log at `start` would split that one composition across the cut, so this says how
 * far past `start` the cut has to move for it to stay whole.
 *
 * The next step's taps start from the cut without waiting for that second end, so its `keydown` can
 * reach the page first. An end behind such a key belongs to the composition before the key, and moving
 * it back would carry the next step's key with it, so this throws rather than give it to either step.
 * A `keyup` does not mark a new tap: the count includes releases up to the last duplicate end, so they
 * move with it in order, and only a `keydown` between the ends refuses.
 */
export function trailingEnds(
  events: Array<{type: string; data?: unknown; text?: unknown}>,
  start: number,
): number {
  let before = start - 1
  let sawKeydown = false
  while (
    events[before]?.type === 'keydown' ||
    events[before]?.type === 'keyup'
  ) {
    sawKeydown ||= events[before]?.type === 'keydown'
    before -= 1
  }
  const closed = events[before]
  // An end right after an end is the only shape this answers for: the text it leaves the field with is
  // what says it wrote nothing, and the end that closed the composition is what that text is read from.
  if (closed?.type !== 'compositionend' || typeof closed.text !== 'string') {
    return 0
  }
  const closesAgain = (event: (typeof events)[number]) =>
    event.type === 'compositionend' &&
    event.data === '' &&
    event.text === closed.text
  let cut = start
  for (let next = start; next < events.length; next += 1) {
    const event = events[next]!
    if (event.type === 'keydown' || event.type === 'keyup') {
      sawKeydown ||= event.type === 'keydown'
      continue
    }
    if (!closesAgain(event)) {
      break
    }
    if (sawKeydown) {
      throw new Error(
        "iOS closed a composition after the next step's key reached the page; thumbjar can't attribute that end",
      )
    }
    cut = next + 1
  }
  return cut - start
}

/**
 * The last of `records` that holds a composition event: the record a {@link trailingEnds} end closes the
 * composition of. A record of only keys or of nothing at all holds no composition for it to close.
 */
export function lastComposition<Record extends {events: Array<{type: string}>}>(
  records: Record[],
): Record | undefined {
  return records.findLast((record) =>
    record.events.some((event) => event.type.startsWith('composition')),
  )
}
