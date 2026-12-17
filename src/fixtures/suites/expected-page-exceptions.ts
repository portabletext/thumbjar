import {beforeEach, test, vi} from 'vitest'
import type {Thumb} from '../../chain.ts'
import {PageExceptionError} from '../../device/cdp.ts'
import {expectPageException, jar} from '../../vitest/jar.ts'

// `test.fails` tests that declare the page exception they expect with `expectPageException`, on the fake
// Gboard device. Only the first is met; each other one fails the file or its report.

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

const pageThrows = (message: string) =>
  new PageExceptionError(
    `Uncaught in \`window.__thumbjar.action("load")\`: ${message}`,
  )

test.fails('Scenario: A healthy call, then the declared one, whose exception the read after a failed tap finds', async (context) => {
  globalThis.gboardDevice.rejectedTaps = [undefined, 2]
  globalThis.gboardDevice.pageExceptionReads = [undefined, 3]
  await drive(jar(context).thumb.enter())
  // The call rejects with the failed tap; the page exception is in its record.
  await drive(
    expectPageException(context, /getSnapshot failed/)
      .page('load', 'foo')
      .thumb.type('-'),
  )
})

test.fails('Scenario: The page throws another exception', async (context) => {
  globalThis.gboardDevice.pageActionErrors = [pageThrows('Error: boom')]
  await drive(
    expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
  )
})

test.fails('Scenario: A healthy call, then an unrelated assertion', async (context) => {
  await drive(expectPageException(context, /getSnapshot failed/).thumb.enter())
  throw new Error('an unrelated assertion')
})

test.fails('Scenario: A healthy call the test passes on', async (context) => {
  await drive(expectPageException(context, /getSnapshot failed/).thumb.enter())
})

test.fails('Scenario: A caught exception on another call, then a healthy declared call', async (context) => {
  globalThis.gboardDevice.pageActionErrors = [
    pageThrows('Error: getSnapshot failed'),
  ]
  await drive(jar(context).page('load', 'foo')).catch(() => {})
  await drive(expectPageException(context, /getSnapshot failed/).thumb.enter())
  throw new Error('an unrelated assertion')
})

test.fails('Scenario: The declared exception, caught, then another call', async (context) => {
  globalThis.gboardDevice.pageActionErrors = [
    pageThrows('Error: getSnapshot failed'),
  ]
  await drive(
    expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
  ).catch(() => {})
  await drive(jar(context).thumb.enter())
  throw new Error('an unrelated assertion')
})

test.fails('Scenario: A declared chain that never runs, and a second declaration', (context) => {
  expectPageException(context, /getSnapshot failed/).thumb.enter()
  expectPageException(context, /getSnapshot failed/)
})

test('Scenario: A declaration outside test.fails, caught', (context) => {
  try {
    expectPageException(context, /getSnapshot failed/)
  } catch {
    // The setup file still fails the file on it.
  }
})

test.fails('Scenario: A declared case the keyboard cannot drive', async (context) => {
  await expectPageException(context, /getSnapshot failed/)
    .thumb.keys('kyou')
    .pick('今日')
    .run()
})
