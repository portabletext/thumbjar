import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('iOS proof: converting kyou to 今日', async (context) => {
  const run = await jar(context).thumb.keys('kyou').pick('今日').run()
  expect(run.text).toContain('今日')
})
