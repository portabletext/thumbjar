import {runOnDevice} from 'thumbjar'
import {expect, test} from 'vitest'

test('iOS proof: text with capitals, digits and symbols', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: 'Hi, A&B 1+2=3!', commit: 'none'}],
  })
  expect(run.text?.replaceAll('\u00a0', ' ')).toEqual('Hi, A&B 1+2=3!')
})

test('iOS proof: letters still type', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'page', action: 'load', args: 'x'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
    ],
  })
  expect(run.text?.replaceAll('\u00a0', ' ')).toMatch(/^x ?[kK]you ?$/)
})
