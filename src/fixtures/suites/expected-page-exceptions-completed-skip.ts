import {beforeEach, test, vi} from 'vitest'
import type {Thumb} from '../../chain.ts'
import {expectPageException} from '../../vitest/jar.ts'

// One `test.fails` test that declares a page exception, finishes the declared call without one, then
// skips. Alone in its file, so no other scenario can fail the file for it.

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
