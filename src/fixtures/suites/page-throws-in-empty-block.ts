import {expect, test, vi} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

test.fails('Scenario: The editor throws while kyou is typed into an empty block', async (context) => {
  vi.useFakeTimers()
  const typing = runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: 'space'},
  ])
  await Promise.allSettled([typing, vi.runAllTimersAsync()])

  expect((await typing).text).toEqual('kyou ')
})
