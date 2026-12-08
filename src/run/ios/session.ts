// Whether a failed test stage on the simulator ever opened a session, from the `verdict.json` and the `appium.log`
// it left.

/** A `POST /session` Appium answered with a 2xx, the one line that says a session opened. */
const SESSION_OPENED = /^.*\[HTTP\] <-- POST \/session 2\d\d /m

/**
 * Whether no test of the run ever got a session on the simulator: every test the verdict holds ended on a driver
 * fault, which on iOS is a failure before the first step, and the Appium this run started answered no `POST
 * /session`. That is a WebDriverAgent launch that never came up, which the run retries once on a fresh simulator.
 *
 * `log` is that server's `appium.log`, or `undefined` when the run did not start the server and so has no log of
 * its own: a developer's own Appium writes elsewhere, and a run that cannot read the one fact never retries, since
 * a retry it cannot justify costs a whole boot. A driver fault alone is no such fact: a session that opened and
 * then failed on the keyboard faults before any step too, and a fresh simulator would fail it again.
 *
 * A verdict with no tests says nothing either: Vitest failed before it ran any, which a fresh simulator would not fix.
 */
export function noSessionOpened(
  verdict: unknown,
  log: string | undefined,
): boolean {
  if (log === undefined || SESSION_OPENED.test(log)) {
    return false
  }
  if (typeof verdict !== 'object' || verdict === null) {
    return false
  }
  const {tests} = verdict as {tests?: unknown}
  if (!Array.isArray(tests) || tests.length === 0) {
    return false
  }
  return tests.every(
    (test: unknown) =>
      typeof test === 'object' &&
      test !== null &&
      (test as {outcome?: unknown}).outcome === 'driver fault',
  )
}
