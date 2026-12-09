import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

// "the" is a word the iOS keyboard's autocorrect leaves alone. The keyboard starts with Shift on even after
// loaded text, because it reads the field's text only on a native selection change, so it types "The".

test('Scenario: Typing the after existing text', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('the')
    .space()
    .run()

  // Safari keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('xThe ')
})
