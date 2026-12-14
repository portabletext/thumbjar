import {expect, test} from 'vitest'
import {driverRuns} from '../../driver.ts'
import type {Run, Step} from '../../steps.ts'
import {jar} from '../../vitest/jar.ts'

/** The message the chain's run failed with, or `'ran'` when it drove the case. */
function failure(run: Promise<Run>): Promise<string> {
  return run.then(
    () => 'ran',
    (error: Error) => error.message,
  )
}

test('Scenario: A null step fails the case before the device', async (context) => {
  expect(
    await failure(
      jar(context)
        .steps([null as never, {type: 'enter'}])
        .run(),
    ),
  ).toEqual('Malformed step 1: None is not a step')
})

test('Scenario: A backspace of no taps fails the case before the device', async (context) => {
  expect(await failure(jar(context).thumb.backspace(0).run())).toEqual(
    'Malformed step 1 (backspace): `times` is 0, not a positive integer',
  )
})

test('Scenario: A page step with no action name fails the case before the device', async (context) => {
  expect(await failure(jar(context).page('').run())).toEqual(
    'Malformed step 1 (page): a `page` step needs a nonempty action `name`',
  )
})

test('Scenario: A compose step that types `text` fails the case before the device', async (context) => {
  expect(
    await failure(
      jar(context)
        .steps([{type: 'enter'}, {type: 'compose', text: 'foo'} as never])
        .run(),
    ),
  ).toEqual(
    'Malformed step 2 (compose): a `compose` step taps `letters`, and a `type` step types `text`',
  )
})

test('Scenario: Keys outside a to z fail the case before the device', async (context) => {
  expect(await failure(jar(context).thumb.keys('Hello').space().run())).toEqual(
    "Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and 'H' is not one, so pass that text to `.type(text)`",
  )
})

test('Scenario: Every malformed step is named, before the step only Gboard cannot drive', async (context) => {
  const steps: Step[] = [
    {type: 'enter'},
    {type: 'page', name: 42} as never,
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    {type: 'type', text: null} as never,
  ]

  expect(await failure(jar(context).steps(steps).run())).toEqual(
    'Malformed step 2 (page): a `page` step needs a nonempty action `name`; step 4 (type): `text` is None, not a string',
  )
})

test('Scenario: A candidate on the English keyboard is still skipped, not failed', async (context) => {
  await jar(context).thumb.keys('kyou').pick('今日').run()
})

test('Scenario: The device saw none of the malformed cases', () => {
  expect({
    calls: globalThis.deviceCalls,
    runs: driverRuns.map((run) => run.test),
  }).toEqual({calls: [], runs: []})
})
