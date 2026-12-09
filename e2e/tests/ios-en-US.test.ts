import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

// The iOS keyboard autocorrects and autocapitalises, as on a person's phone. So these cases type words its
// dictionary leaves alone, and type them after loaded text that ends mid-sentence, where it capitalises
// nothing.

test('Scenario: Typing hello and there after existing text', async (context) => {
  const run = await jar(context)
    .page('load', 'I said ')
    .thumb.keys('hello')
    .space()
    .keys('there')
    .space()
    .run()

  // Safari keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('I said hello there ')
})

test('Scenario: Deleting the last word and the space it was committed with', async (context) => {
  const run = await jar(context)
    .page('load', 'I said ')
    .thumb.keys('hello')
    .space()
    .keys('there')
    .space()
    // The six characters the second `.keys` and its `.space()` left: `there` and the space.
    .backspace(6)
    .run()

  expect(run.text?.replaceAll(' ', ' ')).toEqual('I said hello ')
})

// The planted bug: from `plantBeforeinputBug` on, the page keeps its own text and builds it from `beforeinput`
// the desktop way, appending each event's `data`. That text starts empty, so it is already missing what the
// field held when the plant ran, and every later read drifts further. The word is committed with Space, so no
// step can fail on the keyboard: only the assertion can fail, which `test.fails` expects.
test.fails('Scenario: Typing hello in a field that handles input in beforeinput', async (context) => {
  const run = await jar(context)
    .page('load', 'I said ')
    .page('plantBeforeinputBug')
    .thumb.keys('hello')
    .space()
    .run()

  expect(run.text?.replaceAll(' ', ' ')).toEqual('I said hello ')
})
