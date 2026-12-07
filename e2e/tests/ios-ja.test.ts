import {runOnDevice} from 'thumbjar'
import {expect, test} from 'vitest'

test('iOS proof: Romaji selected and converting kyou', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'page', action: 'load', args: 'x'},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ],
  })
  expect(run.text).toEqual('x今日')
})
