import {expect, test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

let startSibling: () => void
const siblingStarted = new Promise<void>((resolve) => {
  startSibling = resolve
})
let finishCall: () => void
const callFinished = new Promise<void>((resolve) => {
  finishCall = resolve
})

test.concurrent('Scenario: An unsupported case in a concurrent test skips that test', async (context) => {
  await siblingStarted
  try {
    await runSteps(context, [{type: 'compose', letters: '💥', commit: 'space'}])
  } finally {
    finishCall()
  }
})

test.concurrent('Scenario: A concurrent test fails its own assertion', async () => {
  startSibling()
  await callFinished
  expect('foo').toEqual('bar')
})
