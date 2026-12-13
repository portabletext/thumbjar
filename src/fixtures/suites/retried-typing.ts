import {expect, test, vi} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'
import {jar} from '../../vitest/jar.ts'

test('Scenario: A call with its steps in place of the context throws before the device', () => {
  const steps = [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ]

  expect(() => jar(steps as never)).toThrow(
    '`jar` takes the context Vitest passes to the test: `test(name, async (context) => { await jar(context)…run() })`',
  )
  expect({runs: driverRuns, calls: globalThis.deviceCalls}).toEqual({
    runs: [],
    calls: [],
  })
})

test('Scenario: Typing kyou after a driver fault', async (context) => {
  vi.useFakeTimers()
  const typing = runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ])
  await vi.runAllTimersAsync()
  const typed = await typing

  expect({text: typed.text, calls: globalThis.deviceCalls}).toEqual({
    text: '今日',
    calls: [
      'attempt 1',
      'dump start',
      'dump stopped',
      'close chrome',
      'attempt 2',
      'close chrome',
    ],
  })
})
