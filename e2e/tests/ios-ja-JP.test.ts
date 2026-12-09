import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('Scenario: Converting kyou to 今日 twice', async (context) => {
  const run = await jar(context)
    .thumb.keys('kyou')
    .pick('今日')
    .keys('kyou')
    .pick('今日')
    .run()

  expect(run.text).toEqual('今日今日')
})

// The planted bug: from `plantBeforeinputBug` on, the page keeps its own text and builds it from
// `beforeinput` the desktop way, appending each event's `data`. During a composition `data` is the whole
// composition so far, not what was added, so the page's text drifts from the field's. The plant changes only
// what the page reports, not what the keyboard offers, so 今日 is still there to pick and only the assertion
// can fail, which `test.fails` expects.
test.fails('Scenario: Converting kyou to 今日 in a field that handles input in beforeinput', async (context) => {
  const run = await jar(context)
    .page('plantBeforeinputBug')
    .thumb.keys('kyou')
    .pick('今日')
    .run()

  expect(run.text).toEqual('今日')
})
