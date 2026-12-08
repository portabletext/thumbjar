import {expect, test} from 'vitest'
import {runSteps} from '../../vitest/run-steps.ts'

test.fails('Scenario: Pressing Enter in an empty block', async (context) => {
  const run = await runSteps(context, [{type: 'enter'}])

  expect(run.text).toEqual('\n')
})
