// `timing.txt` holds one block of lines per simulator run, the retry's after the `RETRY` line that
// `thumbjar run` writes when it decides to retry. `thumbjar run` writes `BOOTED` once its simulator has
// finished booting, `PREP FAILED: <reason>` when preparation failed, `PREP NO_SESSION` when the test stage
// could not open a session on the simulator, and one `CHECKED <verdict>` line once its last stage has ended:
// `skipped` when no check was needed, or the device check's `device` or `lost` after a failed stage. A booted
// run without that line ended before the check reached a verdict.

type RunState = 'never booted' | 'lost' | 'no session' | 'no retry'

/**
 * Whether to run once more after a failed first run on the simulator: only when it never finished booting,
 * when simctl no longer reaches it after boot, or when no session opened on a simulator the check found
 * reachable, which is a WebDriverAgent or Safari attach that failed before any step ran. A test failure on a
 * reachable simulator is never retried, and neither is a retry.
 */
export function retryAfter(
  timing: string,
): {retry: false} | {retry: true; line: string} {
  const runs = timing.split(/^RETRY$/m)
  const [first] = runs
  if (runs.length > 1 || first === undefined) {
    return {retry: false}
  }
  const state = runState(first)
  if (state === 'never booted') {
    return {
      retry: true,
      line: 'BOOT_RETRY: the simulator never booted, retrying once on a freshly booted simulator',
    }
  }
  if (state === 'lost') {
    return {
      retry: true,
      line: 'DEVICE_LOST_RETRY: simctl lost the simulator after boot, retrying once on a freshly booted simulator',
    }
  }
  if (state === 'no session') {
    return {
      retry: true,
      line: 'NO_SESSION_RETRY: no Safari session opened on the simulator, retrying once on a freshly booted simulator',
    }
  }
  return {retry: false}
}

function runState(run: string): RunState {
  if (!/^BOOTED /m.test(run)) {
    return 'never booted'
  }
  const verdict = /^CHECKED (\w+) at \d+$/m.exec(run)?.[1]
  if (verdict === 'lost') {
    return 'lost'
  }
  if (verdict !== 'device') {
    return 'no retry'
  }
  return /^PREP NO_SESSION$/m.test(run) ? 'no session' : 'no retry'
}
