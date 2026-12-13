import {expect, test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

test.fails('Scenario: Typing kyou into an empty block', async (context) => {
  const typed = await runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ])

  expect(typed.text).toEqual('今日')
})
