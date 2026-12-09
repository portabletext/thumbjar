import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

// iOS autocorrect is on, as on a phone, so "kyou" may come back as another word ("Khoi").
// The proof is that four letters and a space reached the field after the existing text.
test('iOS proof: typing kyou after existing text', async (context) => {
  const run = await jar(context).page('load', 'x').thumb.keys('kyou').space().run()
  expect(run.text?.replaceAll('\u00a0', ' ')).toMatch(/^x ?[A-Za-z]{3,6} $/)
})
