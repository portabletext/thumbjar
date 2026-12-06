import {expect, inject, test, vi} from 'vitest'
import {runOnDevice} from '../../driver.ts'

const keyboard = () => inject('thumbjar')?.keyboard ?? 'en'

test('Scenario: Two calls', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  gboardDevice.keyboard = keyboard()
  const first = runOnDevice(context, {
    steps: [{type: 'page', action: 'load', args: 'foo'}, {type: 'enter'}],
  })
  await vi.runAllTimersAsync()
  expect((await first).text).toEqual('foo\n')
  gboardDevice.reset()
  gboardDevice.keyboard = keyboard()
  const second = runOnDevice(context, {
    steps: [{type: 'page', action: 'load', args: 'foo'}, {type: 'enter'}],
  })
  await vi.runAllTimersAsync()
  expect((await second).text).toEqual('foo\n')
})

test('Scenario: Two calls retry', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  gboardDevice.keyboard = keyboard()
  gboardDevice.recordEvents = true
  gboardDevice.typedOverrides = ['7']
  gboardDevice.adbAnswers = [
    {
      match: /force-stop/,
      answer: {stdout: '', stderr: 'error: device offline\n', code: 1},
    },
  ]
  const running = runOnDevice(context, {
    steps: [{type: 'compose', letters: 'a', commit: 'none'}],
  })
  await Promise.allSettled([running, vi.runAllTimersAsync()])
  await running
})

test('Scenario: Caught driver fault', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  gboardDevice.keyboard = keyboard()
  gboardDevice.lostReads = [1, 1]
  const running = runOnDevice(context, {
    steps: [{type: 'page', action: 'load', args: 'foo'}, {type: 'enter'}],
  })
  await Promise.allSettled([running, vi.runAllTimersAsync()])
  // The test caught the call's fault and fails on its own, unrelated assertion.
  await running.catch(() => {})
  expect('later').toEqual('unrelated')
})
