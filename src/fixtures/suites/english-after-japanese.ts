import {beforeEach, expect, test, vi} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

beforeEach(() => {
  gboardDevice.reset()
  vi.useFakeTimers()
})

test('Scenario: An English run reports when Gboard is still on Japanese', async (context) => {
  gboardDevice.keyboard = 'ja-JP'
  const running = runSteps(context, [
    {type: 'compose', letters: 'hello', commit: 'space'},
  ])
  const result = expect(running).rejects.toThrow(
    "Setup did not leave the emulator on the project's language: wanted en-US (1), selected ja-JP (2).",
  )
  await vi.runAllTimersAsync()
  await result
  expect(
    gboardDevice.calls.filter(
      (call) => call.startsWith('tap ') && call !== 'tap field',
    ),
  ).toEqual([])
})
