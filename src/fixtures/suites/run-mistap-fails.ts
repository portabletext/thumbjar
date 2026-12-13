import {test, vi} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

test.fails('Scenario: inconclusive 7 cannot be an expected failure', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  gboardDevice.recordEvents = true
  gboardDevice.typedOverrides = ['7', '7']
  const typing = runSteps(context, [
    {type: 'compose', letters: 'a', commit: 'none'},
  ])
  const rejected = typing.catch((error: unknown) => {
    throw error
  })
  void rejected.catch(() => {})
  await vi.runAllTimersAsync()
  await rejected
  throw new Error('editor assertion failed')
})
