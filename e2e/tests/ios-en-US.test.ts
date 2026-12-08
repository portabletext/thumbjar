import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('iOS proof: typing kyou after existing text', async (context) => {
  const run = await jar(context).page('load', 'x').thumb.keys('kyou').space().run()
  expect(run.text?.replaceAll('\u00a0', ' ')).toMatch(/^x ?[kK]you ?$/)
})
