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
