// Whether a failed test stage on the simulator ever opened a session, from the `calls.jsonl`, the
// `tests.jsonl` and the `appium.log` it left.

import type {CallRecord, TestRecord} from '../../records.ts'
import {testOutcome} from '../../summary.ts'

/** A `POST /session` Appium answered with a 2xx, the one line that says a session opened. */
const SESSION_OPENED = /^.*\[HTTP\] <-- POST \/session 2\d\d /m

/**
 * Whether nothing the run ran ever got a session on the simulator: it all ended on a driver fault, which
 * on iOS is a failure before the first step, and the Appium this run started answered no `POST /session`.
 * That is a WebDriverAgent launch that never came up, which the run retries once on a fresh simulator.
 *
 * `log` is that server's `appium.log`, or `undefined` when the run did not start the server and so has no
 * log of its own: a developer's own Appium writes elsewhere, and a run that cannot read the one fact never
 * retries, since a retry it cannot justify costs a whole boot. A driver fault alone is no such fact: a
 * session that opened and then failed on the keyboard faults before any step too, and a fresh simulator
 * would fail it again.
 *
 * `tests` are the records a runner's adapter wrote, where there are any. With them the rule is the one
 * 1.2.1 released, read off the records rather than `verdict.json`: every test of the run ended on a
 * driver fault, which is its own state and the state of the last call it made. A test that ran nothing has no
 * outcome and is no driver fault, and neither is one that passed without a device call, so a run holding
 * either is left alone, as it was before.
 *
 * Without them the command ran under a runner thumbjar has no adapter for, and the calls are all there
 * is: every call ended on a driver fault. That is not the same question, since a test can end without a
 * call and a call says nothing of the test around it, so it is only asked where no test record exists.
 *
 * Either way a run with nothing to read says nothing: the command failed before it ran anything, which a
 * fresh simulator would not fix.
 *
 * It reads each call's driver state rather than its one-word outcome, since `inconclusive` and `device
 * offline` are not driver faults: a call that typed and then lost the device had its session.
 */
export function noSessionOpened(
  calls: CallRecord[],
  log: string | undefined,
  tests?: TestRecord[],
): boolean {
  if (log === undefined || SESSION_OPENED.test(log)) {
    return false
  }
  if (tests !== undefined) {
    if (tests.length === 0) {
      return false
    }
    const byId = new Map(calls.map((call) => [call.id, call]))
    return tests.every((test) => {
      // A test that ran nothing has no outcome, and an entry without one was never a driver fault.
      if (test.state === 'not run') {
        return false
      }
      const claimed = test.calls.flatMap((id) => {
        const call = byId.get(id)
        return call === undefined ? [] : [call]
      })
      // A call that ended as a mistake in the case read the page, so a session opened, whatever call came after.
      if (claimed.some((call) => call.state === 'case-mistake')) {
        return false
      }
      const last = claimed.at(-1)
      return (
        testOutcome({
          passed: test.state === 'passed',
          fails: test.fails === true,
          state: last?.state,
        }) === 'driver fault'
      )
    })
  }
  if (calls.length === 0) {
    return false
  }
  return calls.every(
    (call) =>
      call.state === 'faulted' ||
      call.state === 'aborted' ||
      call.state === 'driving',
  )
}
