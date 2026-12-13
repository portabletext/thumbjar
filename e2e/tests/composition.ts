// What a run's recorded events say about the compositions a keyboard opened and closed, which the
// Japanese cases read on both platforms: a keyboard writes a word into a composition, so how many it
// opened, whether it nested them and whether it left one open is what those cases claim. How many events
// a keyboard spends closing one composition is its own business, and the two platforms differ on it.

import type {Run} from 'thumbjar'

/** Walk the run's compositions: how many started under an open one, and whether one is open at the end. */
function walk(run: Run): {nested: number; open: boolean} {
  let nested = 0
  let open = false
  for (const event of run.events) {
    if (event.type === 'compositionstart') {
      if (open) {
        nested += 1
      }
      open = true
    } else if (event.type === 'compositionend') {
      open = false
    }
  }
  return {nested, open}
}

/** How many times a composition started while another was still open. */
export function nestedCompositions(run: Run): number {
  return walk(run).nested
}

/** Whether the run ended with a composition still open, which is a word the field holds half-typed. */
export function openComposition(run: Run): boolean {
  return walk(run).open
}

/** How many compositions each step opened, in order. */
export function compositionstartPerStep(run: Run): number[] {
  return run.steps.map(
    (step) =>
      step.events.filter((event) => event.type === 'compositionstart').length,
  )
}

/**
 * Each step that composed a word and left its composition open, by its number in the run. A step that
 * opens a composition the keyboard has committed has to close it before the step ends: the word is in the
 * field, so an end left for the next step is one composition cut in two. A step that opens none, or that
 * only extends one the step before it left open, is not one of these and is left out.
 */
export function stepsLeftComposing(run: Run): number[] {
  return run.steps.flatMap((step, index) => {
    let open = false
    let opened = false
    for (const event of step.events) {
      if (event.type === 'compositionstart') {
        open = true
        opened = true
      } else if (event.type === 'compositionend') {
        open = false
      }
    }
    return opened && open ? [index + 1] : []
  })
}
