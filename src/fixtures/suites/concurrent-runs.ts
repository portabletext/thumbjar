import {expect, test, vi} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'

let releaseFirstAttempt: () => void
globalThis.holdFirstAttempt = new Promise<void>((resolve) => {
  releaseFirstAttempt = resolve
})

test.concurrent('Scenario: Pressing Enter in a concurrent test', async (context) => {
  const run = runSteps(context, [{type: 'enter'}])
  // The other test's call is made while this one is still on the device.
  await vi.waitFor(() => expect(driverRuns.length).toEqual(2))
  releaseFirstAttempt()

  expect((await run).text).toEqual('foo')
})

test.concurrent('Scenario: Pressing Backspace in a concurrent test', async (context) => {
  const run = await runSteps(context, [{type: 'backspace'}])

  expect(run.text).toEqual('foo')
})

test('Scenario: Each call drove the device on its own, under its own test', () => {
  expect({calls: globalThis.deviceCalls, runs: driverRuns}).toEqual({
    calls: [
      'start en-US/pressing-enter-in-a-concurrent-test/1/pressing-enter-in-a-concurrent-test',
      'end en-US/pressing-enter-in-a-concurrent-test/1/pressing-enter-in-a-concurrent-test',
      'start en-US/pressing-backspace-in-a-concurrent-test/1/pressing-backspace-in-a-concurrent-test',
      'end en-US/pressing-backspace-in-a-concurrent-test/1/pressing-backspace-in-a-concurrent-test',
    ],
    runs: [
      {
        test: 'Scenario: Pressing Enter in a concurrent test',
        fails: false,
        state: 'complete',
      },
      {
        test: 'Scenario: Pressing Backspace in a concurrent test',
        fails: false,
        state: 'complete',
      },
    ],
  })
})
