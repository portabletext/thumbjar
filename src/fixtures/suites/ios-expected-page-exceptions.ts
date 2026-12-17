import {dirname} from 'node:path'
import {beforeEach, expect, test, vi} from 'vitest'
import {readCalls} from '../../records.ts'
import {expectPageException} from '../../vitest/jar.ts'
import {device, pageActions, safariError} from './ios-simulator.ts'

// `test.fails` tests that declare the page exception they expect with `expectPageException`, on the mocked
// iOS simulator: one met, one that threw another exception, and one whose call is still cleaning up when
// its test times out and finishes only in the test after.

// The out directory the inner run's session names. The simulator fixture opens one of its own for each
// test, and the calls and the test records of this file have to be read from the same one.
const out = dirname(process.env.THUMBJAR_SESSION!)

beforeEach(() => {
  device.out = out
  device.keyboard = 'en-US'
})

const cleanup = vi.hoisted(() => ({release: () => {}}))

test.fails('Scenario: The page action throws the exception the test expects', async (context) => {
  pageActions({})
  await expectPageException(context, /Unknown page action: missing/)
    .page('missing')
    .run()
})

test.fails('Scenario: The page action throws another exception', async (context) => {
  pageActions({
    boom: () => {
      throw safariError(new Error('boom'), 'action')
    },
  })
  await expectPageException(context, /Unknown page action: missing/)
    .page('boom')
    .run()
})

// The page exception is recorded when the action fails, and the session cleanup that follows is held
// until the next test, so the call has not settled when this test times out.
test.fails('Scenario: The call is still cleaning up when the test times out', async (context) => {
  pageActions({})
  device.deleteSession.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        cleanup.release = resolve
      }),
  )
  await expectPageException(context, /Unknown page action: missing/)
    .page('missing')
    .run()
}, 500)

test('Scenario: The cleanup finishes before the file ends', async () => {
  cleanup.release()
  await vi.waitFor(() => expect(readCalls(out)).toHaveLength(3))
})
