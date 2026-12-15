import {expect, test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'

// What a `type` character Gboard has no key for leaves in `calls.jsonl`. Its search runs on the device, so
// the call has a line of the driver's own rather than one of a call that never reached it, and an earlier
// call of the same test keeps its own line beside it.

test('Scenario: A character Gboard has no key for', async (context) => {
  await runSteps(context, [{type: 'type', text: 'a€'}])
})

test('Scenario: A character Gboard has no key for, after an earlier call', async (context) => {
  const first = await runSteps(context, [
    {type: 'page', name: 'load', args: 'foo'},
    {type: 'enter'},
  ])
  expect(first.text).toEqual('foo\n')
  globalThis.gboardDevice.reset()
  await runSteps(context, [{type: 'type', text: '€'}])
})
