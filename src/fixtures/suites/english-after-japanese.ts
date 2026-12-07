import {beforeEach, expect, test, vi} from 'vitest'
import {runSteps} from '../../driver.ts'

beforeEach(() => {
  gboardDevice.reset()
  vi.useFakeTimers()
})

test('Scenario: An English run types on the English layout when Gboard opens on Japanese from an earlier run', async (context) => {
  gboardDevice.keyboard = 'ja'
  const running = runSteps(context, [
    {type: 'compose', letters: 'hello', commit: 'space'},
  ])
  await vi.runAllTimersAsync()
  const run = await running
  expect(gboardDevice.calls.filter((call) => call.startsWith('tap '))).toEqual([
    'tap field',
    'tap 次の言語',
    'tap h',
    'tap e',
    'tap l',
    'tap l',
    'tap o',
    'tap Space',
  ])
  expect(run.text).toEqual('hello ')
})
