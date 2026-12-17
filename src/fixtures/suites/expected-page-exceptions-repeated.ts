import {aroundEach, beforeEach, describe, test, vi} from 'vitest'
import type {Thumb} from '../../chain.ts'
import {PageExceptionError} from '../../device/cdp.ts'
import {expectPageException, jar} from '../../vitest/jar.ts'

// `test.fails` tests that use `expectPageException` and are set to run more than once, with `retry` or
// `repeats`, on the fake Gboard device. Each is refused, whatever its runs do.

beforeEach(() => {
  globalThis.gboardDevice.reset()
  vi.useFakeTimers()
})

/** Run `chain` while the fake timers run, and answer what `.run()` returned. */
async function drive(chain: Pick<Thumb, 'run'>) {
  const running = chain.run()
  await vi.runAllTimersAsync()
  return running
}

const crash = () => {
  globalThis.gboardDevice.pageActionErrors = [
    new PageExceptionError(
      'Uncaught in `window.__thumbjar.action("load")`: Error: getSnapshot failed',
    ),
  ]
}

test.fails(
  'Scenario: A repeat ends on the declared exception',
  {repeats: 1},
  async (context) => {
    crash()
    await drive(
      expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
    )
  },
)

test.fails(
  'Scenario: A retry ends on the declared exception',
  {retry: 1},
  async (context) => {
    crash()
    await drive(
      expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
    )
  },
)

// The teardown of the first repeat makes a healthy call after the test ended, which the second repeat's
// own matching call must not hide.
describe('with a teardown that makes a call', () => {
  aroundEach(async (runTest, context) => {
    await runTest()
    await drive(jar(context).page('load', 'teardown'))
  })

  test.fails(
    'Scenario: A repeat whose teardown makes another call',
    {repeats: 1},
    async (context) => {
      crash()
      await drive(
        expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
      )
    },
  )
})
