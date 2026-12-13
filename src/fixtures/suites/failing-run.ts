import {expect, test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

test.fails('Scenario: Pressing Enter in an empty block', async (context) => {
  const run = await runSteps(context, [{type: 'enter'}])

  expect(run.text).toEqual('\n')
})
