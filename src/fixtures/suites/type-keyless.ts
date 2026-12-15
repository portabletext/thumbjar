import {expect, test} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'

test('Scenario: A character Gboard has no key for skips the test', async (context) => {
  await runSteps(context, [{type: 'enter'}, {type: 'type', text: 'a€'}])
})

test.fails('Scenario: A test.fails case the missing key skipped is no expected failure', async (context) => {
  await runSteps(context, [{type: 'type', text: '€'}])
})

test('Scenario: Neither call ended on a driver fault, and no key was tapped', () => {
  expect({
    runs: driverRuns.map((run) => [run.test, run.state]),
    tapped: gboardDevice.calls.filter(
      (call) => call.startsWith('tap ') && call !== 'tap field',
    ),
  }).toEqual({
    runs: [
      ['Scenario: A character Gboard has no key for skips the test', 'skipped'],
      [
        'Scenario: A test.fails case the missing key skipped is no expected failure',
        'skipped',
      ],
    ],
    tapped: [],
  })
})
