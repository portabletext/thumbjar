import {jar, type Run} from 'thumbjar'
import {expect, test} from 'vitest'

/** Where each step opened and closed a composition, in order, which says where a word was committed. */
function compositionPerStep(run: Run): string[][] {
  return run.steps.map((step) =>
    step.events
      .filter(
        (event) =>
          event.type === 'compositionstart' || event.type === 'compositionend',
      )
      .map((event) => event.type),
  )
}

/** Every line break the run recorded, which a Return tapped on a committed field would add. */
function lineBreaks(run: Run): unknown[] {
  return run.events
    .filter((event) => event.type === 'input')
    .map((event) => event.inputType)
    .filter(
      (inputType) =>
        inputType === 'insertParagraph' || inputType === 'insertLineBreak',
    )
}

// The Romaji keyboard writes a word into a composition, and Space converts it without closing it: the
// field holds a half-typed word until something commits it, which on this keyboard is Return. Return on a
// field with nothing open types a line break instead, so the driver taps it only while the page says a
// composition is open. Two words in a row are what tells the two apart: a missing commit leaves the first
// word's composition open under the second, and a Return too many puts a line break between them.
test('Scenario: Composing ka twice, each committed with Space', async (context) => {
  const run = await jar(context)
    .thumb.keys('ka')
    .space()
    .keys('ka')
    .space()
    .run()

  const [first, second] = run.steps
  expect({
    composition: compositionPerStep(run),
    lineBreaks: lineBreaks(run),
    // What the keyboard converts か to is its own choice, so the test reads the field against the word it
    // committed first rather than naming a conversion.
    extendsTheFirstWord: second?.textAfter?.startsWith(
      first?.textAfter ?? '\u0000',
    ),
    newlineInTheField: run.text?.includes('\n'),
  }).toEqual({
    composition: [
      ['compositionstart', 'compositionend'],
      ['compositionstart', 'compositionend'],
    ],
    lineBreaks: [],
    extendsTheFirstWord: true,
    newlineInTheField: false,
  })
  expect(first?.textAfter).not.toEqual('')
  expect(second?.textAfter).not.toEqual(first?.textAfter)
})

// A type step taps each character's key from the map setup walked, here on the Romaji keyboard's number page.
test('Scenario: Typing digits', async (context) => {
  const run = await jar(context).page('load', 'x').thumb.type('12').run()

  expect(run.text).toEqual('x12')
})
