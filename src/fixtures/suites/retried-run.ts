import {expect, test} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'
import type {Step} from '../../steps.ts'
import {jar} from '../../vitest/jar.ts'

test('Scenario: A call without the test context throws before its steps are checked', () => {
  expect(() =>
    jar(undefined as never)
      .thumb.keys('💥')
      .run(),
  ).toThrow(
    '`jar` takes the context Vitest passes to the test: `test(name, async (context) => { await jar(context)…run() })`',
  )
})

test('Scenario: A call with its steps in place of the context throws before its steps are checked', () => {
  const steps = [{type: 'compose', letters: '💥', commit: 'space'}]

  expect(() => jar(steps as never)).toThrow(
    '`jar` takes the context Vitest passes to the test: `test(name, async (context) => { await jar(context)…run() })`',
  )
})

test('Scenario: Pressing Enter after a driver fault', async (context) => {
  const run = await runSteps(context, [{type: 'enter'}])

  expect({text: run.text, calls: globalThis.deviceCalls}).toEqual({
    text: 'foo\n',
    calls: ['attempt 1', 'close chrome', 'attempt 2', 'close chrome'],
  })
})

test('Scenario: A candidate on the English keyboard is unsupported and never reaches the device', async (context) => {
  await runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    {type: 'enter'},
  ])
})

test('Scenario: Letters without a key, after a step Gboard drives, are unsupported and never reach the device', async (context) => {
  await runSteps(context, [
    {type: 'enter'},
    {type: 'compose', letters: '💥', commit: 'space'},
  ])
})

test.fails('Scenario: An empty slot before a step Gboard drives is unsupported and never reaches the device', async (context) => {
  const steps = new Array<Step>(2)
  steps[1] = {type: 'enter'}
  await runSteps(context, steps)
})

test('Scenario: A null step before a step Gboard drives is unsupported and never reaches the device', async (context) => {
  await runSteps(context, [null as never, {type: 'enter'}])
})

test('Scenario: The device saw only the case Gboard can drive', () => {
  expect({
    calls: globalThis.deviceCalls,
    runs: driverRuns.map((run) => run.test),
  }).toEqual({
    calls: ['attempt 1', 'close chrome', 'attempt 2', 'close chrome'],
    runs: ['Scenario: Pressing Enter after a driver fault'],
  })
})
