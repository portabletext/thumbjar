import {test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

test('Scenario: An unsupported case raised after the driver recorded the call', async (context) => {
  await runSteps(context, [{type: 'enter'}])
})
