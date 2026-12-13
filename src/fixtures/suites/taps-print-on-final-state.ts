import {beforeEach, expect, test, vi} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'
import type {Step} from '../../steps.ts'

const enterAfterFoo: Step[] = [
  {type: 'page', name: 'load', args: 'foo'},
  {type: 'enter'},
]

beforeEach(() => {
  globalThis.gboardDevice.reset()
  vi.useFakeTimers()
})

test('Scenario: Ordinary failure', async (context) => {
  const running = runSteps(context, enterAfterFoo)
  await vi.runAllTimersAsync()
  const run = await running

  expect(run.text).toEqual('foo')
})

test.fails('Scenario: Expected failure', async (context) => {
  const running = runSteps(context, enterAfterFoo)
  await vi.runAllTimersAsync()
  const run = await running

  expect(run.text).toEqual('foo')
})

test.fails('Scenario: Unexpected pass', async (context) => {
  const running = runSteps(context, enterAfterFoo)
  await vi.runAllTimersAsync()
  const run = await running

  expect(run.text).toEqual('foo\n')
})
