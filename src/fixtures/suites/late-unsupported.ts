import {expect, test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

let startNextTest: () => void
const nextTestStarted = new Promise<void>((resolve) => {
  startNextTest = resolve
})
let finishCall: () => void
const callFinished = new Promise<void>((resolve) => {
  finishCall = resolve
})

test.fails('Scenario: An unsupported case reached after the test timed out', async (context) => {
  await nextTestStarted
  try {
    await runSteps(context, [{type: 'compose', letters: '💥', commit: 'space'}])
  } finally {
    finishCall()
  }
}, 500)

test('Scenario: The next test fails its own assertion', async () => {
  startNextTest()
  await callFinished
  expect('foo').toEqual('bar')
})
