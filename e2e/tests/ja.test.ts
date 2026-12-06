import {runOnDevice, type Run} from 'thumbjar'
import {expect, test} from 'vitest'

/** How many times a composition started while another was still open. */
function nestedCompositions(run: Run): number {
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
  return nested
}

function compositionstartPerStep(run: Run): number[] {
  return run.steps.map(
    (step) =>
      step.events.filter((event) => event.type === 'compositionstart').length,
  )
}

test('Scenario: Converting kyou to 今日 twice', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ],
  })

  expect({
    text: run.text,
    nested: nestedCompositions(run),
    compositionstartPerStep: compositionstartPerStep(run),
  }).toEqual({text: '今日今日', nested: 0, compositionstartPerStep: [1, 1]})
})

test('Scenario: Composing kyou', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', letters: 'kyou', commit: 'none'}],
  })

  expect({
    text: run.text,
    nested: nestedCompositions(run),
    compositionstartPerStep: compositionstartPerStep(run),
  }).toEqual({text: 'きょう', nested: 0, compositionstartPerStep: [1]})
})

// `°` and `§` are on the bottom row of the 記号キーボード panel, which its grid cuts off until it is scrolled.
test('Scenario: Typing symbols as text, from the number pad and the 記号キーボード panel', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: '#*@ (1)°§', commit: 'none'}],
  })

  // Chrome keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll('\u00a0', ' ')).toEqual('#*@ (1)°§')
})

// The planted bug: `beforeinput.html` appends every `beforeinput` `data` to its own text,
// which drifts from what Gboard composes. The composition is left open, so no candidate is required and
// the call cannot end on a missing one: only the assertion can fail, which `test.fails` expects.
test.fails('Scenario: Composing kyou in a field that handles input in beforeinput', async (context) => {
  const run = await runOnDevice(context, {
    page: 'beforeinput.html',
    steps: [{type: 'compose', letters: 'kyou', commit: 'none'}],
  })

  expect({
    text: run.text,
    nested: nestedCompositions(run),
    compositionstartPerStep: compositionstartPerStep(run),
  }).toEqual({text: 'きょう', nested: 0, compositionstartPerStep: [1]})
})

// The 一般 tab labels these keys by glyph. Full-width punctuation such as `！` and `「` has no key on Japanese Gboard.
test('Scenario: Typing €℃™ from the 一般 tab of the symbol panel', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: '€℃™', commit: 'none'}],
  })
  expect(run.text).toBe('€℃™')
})
