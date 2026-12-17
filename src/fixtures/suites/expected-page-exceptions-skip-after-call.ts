import {beforeEach, test, vi} from 'vitest'
import type {Thumb} from '../../chain.ts'
import {PageExceptionError} from '../../device/cdp.ts'
import {expectPageException} from '../../vitest/jar.ts'

// `test.fails` tests that declare a page exception, finish the declared call, then skip. A skip does not
// hide a call that observed something: each fails the file.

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

test.fails('Scenario: A completed call, then a skip', async (context) => {
  await drive(expectPageException(context, /getSnapshot failed/).thumb.enter())
  context.skip('the bug looks fixed')
})

test.fails('Scenario: The declared exception, caught, then a skip', async (context) => {
  globalThis.gboardDevice.pageActionErrors = [
    new PageExceptionError(
      'Uncaught in `window.__thumbjar.action("load")`: Error: getSnapshot failed',
    ),
  ]
  await drive(
    expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
  ).catch(() => {})
  context.skip('caught it')
})
