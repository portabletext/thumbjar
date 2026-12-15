import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'

test('Scenario: Typing Russian text with punctuation and digits', async (context) => {
  const text = 'Привет, мир! 123'
  const run = await jar(context).thumb.type(text).run()
  expect(run.text).toBe(text)
})
