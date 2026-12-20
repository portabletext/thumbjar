import {expect, test, vi} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'

// A call that ended as a mistake in the case comes first, then the final cleanup of a later call leaves an
// adb process that outlives SIGKILL.

test('Scenario: A refused call comes first', () => {
  driverRuns.push({
    test: 'Scenario: A refused call comes first',
    fails: false,
    state: 'case-mistake',
    reason: 'text is selected',
  })
})

test.fails('Scenario: Stopping Chrome after typing leaves an adb process that outlives SIGKILL', async (context) => {
  globalThis.firstAttemptFaults = false
  vi.useFakeTimers()
  const typing = runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ])
  await Promise.allSettled([typing, vi.runAllTimersAsync()])
  const typed = await typing

  expect(typed.text).toEqual('今日')
})
