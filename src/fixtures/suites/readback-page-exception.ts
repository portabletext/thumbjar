import {beforeEach, expect, test, vi} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'

beforeEach(() => {
  globalThis.gboardDevice.reset()
  vi.useFakeTimers()
})

test('Scenario: A page exception in the read of a step that failed before input ends the call on it', async (context) => {
  globalThis.gboardDevice.rejectedTaps = [2]
  globalThis.gboardDevice.pageExceptionReads = [3]
  const running = runSteps(context, [
    {type: 'page', name: 'load', args: 'foo'},
    {type: 'type', text: '-'},
  ]).catch((error: unknown) => error)
  await vi.runAllTimersAsync()
  const error = (await running) as Error

  expect({
    cause: String(error.cause),
    run: driverRuns.at(-1),
    attempts: globalThis.gboardDevice.calls.filter((call) =>
      call.startsWith('attempt'),
    ),
  }).toEqual({
    cause: 'Error: injected tap 2 was rejected',
    run: {
      test: 'Scenario: A page exception in the read of a step that failed before input ends the call on it',
      fails: false,
      state: 'page-exception',
      taps: [
        {keys: [], events: []},
        {keys: ['Symbol keyboard'], events: []},
      ],
      pageException:
        'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
    },
    attempts: ['attempt 1'],
  })
})

test('Scenario: A page exception in the read of a step that failed on the retry ends the call on it', async (context) => {
  globalThis.gboardDevice.rejectedTaps = [2, 2]
  globalThis.gboardDevice.pageExceptionReads = [undefined, 3]
  const running = runSteps(context, [
    {type: 'page', name: 'load', args: 'foo'},
    {type: 'type', text: '-'},
  ]).catch((error: unknown) => error)
  await vi.runAllTimersAsync()
  const error = (await running) as Error

  expect({
    cause: String(error.cause),
    run: driverRuns.at(-1),
    attempts: globalThis.gboardDevice.calls.filter((call) =>
      call.startsWith('attempt'),
    ),
  }).toEqual({
    cause: 'Error: injected tap 2 was rejected',
    run: {
      test: 'Scenario: A page exception in the read of a step that failed on the retry ends the call on it',
      fails: false,
      state: 'page-exception',
      taps: [
        {keys: [], events: []},
        {keys: ['Symbol keyboard'], events: []},
      ],
      pageException:
        'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
    },
    attempts: ['attempt 1', 'attempt 2'],
  })
})

test('Scenario: A page exception in the read of a step that failed after input ends the call on it, not inconclusive', async (context) => {
  globalThis.gboardDevice.rejectedTaps = [2]
  globalThis.gboardDevice.pageExceptionReads = [3]
  const running = runSteps(context, [
    {type: 'page', name: 'load', args: 'foo'},
    {type: 'enter'},
  ]).catch((error: unknown) => error)
  await vi.runAllTimersAsync()
  const error = (await running) as Error

  expect({
    cause: String(error.cause),
    run: driverRuns.at(-1),
    attempts: globalThis.gboardDevice.calls.filter((call) =>
      call.startsWith('attempt'),
    ),
  }).toEqual({
    cause: 'Error: injected tap 2 was rejected',
    run: {
      test: 'Scenario: A page exception in the read of a step that failed after input ends the call on it, not inconclusive',
      fails: false,
      state: 'page-exception',
      taps: [
        {keys: [], events: []},
        {keys: ['Enter'], events: []},
      ],
      pageException:
        'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
    },
    attempts: ['attempt 1'],
  })
})

test('Scenario: Another error in the read of a failed step stays a diagnostic, and the call still retries', async (context) => {
  globalThis.gboardDevice.rejectedTaps = [2]
  globalThis.gboardDevice.lostReads = [3]
  const running = runSteps(context, [
    {type: 'page', name: 'load', args: 'foo'},
    {type: 'type', text: '-'},
  ])
  await vi.runAllTimersAsync()
  const run = await running

  expect({
    run,
    driver: driverRuns.at(-1),
    attempts: globalThis.gboardDevice.calls.filter((call) =>
      call.startsWith('attempt'),
    ),
  }).toEqual({
    run: {
      steps: [
        {
          type: 'page',
          status: 'done',
          textAfter: 'foo',
          selectionAfter: {anchor: 3, focus: 3},
          focusedAfter: true,
          keys: [],
          events: [],
        },
        {
          type: 'type',
          status: 'done',
          textAfter: 'foo-',
          selectionAfter: {anchor: 4, focus: 4},
          focusedAfter: true,
          keys: ['Symbol keyboard', '-', 'Letter keyboard'],
          events: [],
        },
      ],
      text: 'foo-',
      selection: {anchor: 4, focus: 4},
      events: [],
    },
    driver: {
      test: 'Scenario: Another error in the read of a failed step stays a diagnostic, and the call still retries',
      fails: false,
      state: 'complete',
      taps: [
        {keys: [], events: []},
        {keys: ['Symbol keyboard', '-', 'Letter keyboard'], events: []},
      ],
    },
    attempts: ['attempt 1', 'attempt 2'],
  })
})

test('Scenario: A page exception in the read after a missing key ends the call on it, not skipped', async (context) => {
  globalThis.gboardDevice.pageExceptionReads = [1]
  const running = runSteps(context, [{type: 'type', text: '\u20ac'}]).catch(
    (error: unknown) => error,
  )
  await vi.runAllTimersAsync()
  const error = (await running) as Error

  expect({
    cause: String(error.cause),
    run: driverRuns.at(-1),
    attempts: globalThis.gboardDevice.calls.filter((call) =>
      call.startsWith('attempt'),
    ),
  }).toEqual({
    cause:
      "Error: '\u20ac' has no key on any page thumbjar can see. Pages searched: letters, capitals, symbols",
    run: {
      test: 'Scenario: A page exception in the read after a missing key ends the call on it, not skipped',
      fails: false,
      state: 'page-exception',
      pageException:
        'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
    },
    attempts: ['attempt 1'],
  })
})
