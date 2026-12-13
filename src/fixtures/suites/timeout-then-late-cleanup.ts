import {expect, test, vi} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'

test.fails('Scenario: Typing kyou into an empty block times out while Chrome stops', async (context) => {
  const typed = await runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ])

  expect(typed.text).toEqual('今日')
}, 500)

test('Scenario: Chrome finishes stopping during the next test', async () => {
  globalThis.finishChromeStop()
  await vi.waitFor(() => expect(globalThis.chromeStopReturned).toEqual(true))

  expect(driverRuns.map((run) => run.state)).toEqual(['aborted'])
})
