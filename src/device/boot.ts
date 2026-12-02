/**
 * Waits until `getprop sys.boot_completed` prints `1`: `read` runs it, `waiting` runs once after the first read
 * that did not, and `sleep` between reads. adb lists an emulator as `device` well before Android finished booting,
 * so this, not adb's state, says the device is booted. The caller bounds the wait, `EMULATOR_BOOT_SECONDS` polled
 * every `BOOT_POLL_SECONDS`.
 */
export async function bootCompleted(steps: {
  read: () => Promise<string>
  waiting: () => Promise<void>
  sleep: () => Promise<void>
}): Promise<void> {
  let waited = false
  while ((await steps.read()).trim() !== '1') {
    if (!waited) {
      waited = true
      await steps.waiting()
    }
    await steps.sleep()
  }
}
