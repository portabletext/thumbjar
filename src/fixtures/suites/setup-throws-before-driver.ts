import {beforeEach, describe, test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

describe('Setup that throws', () => {
  beforeEach(() => {
    throw new Error('setup failed')
  })

  test.fails('Scenario: Typing after a setup that throws', async (context) => {
    await runSteps(context, [{type: 'enter'}])
  })
})

test.fails('Scenario: Same name', async (context) => {
  await runSteps(context, [{type: 'enter'}])
  throw new Error('the editor failed')
})

describe('Same name group', () => {
  beforeEach(() => {
    throw new Error('setup failed')
  })

  test.fails('Scenario: Same name', async (context) => {
    await runSteps(context, [{type: 'enter'}])
  })
})
