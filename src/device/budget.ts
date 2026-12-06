// Time bounds of one `runOnDevice` call, in seconds. Every stage of the call is cut off at
// its bound, so the call ends within `RUN_ON_DEVICE_WORST_SECONDS` however
// the device hangs, as long as its adb processes exit on SIGKILL. After one that does not, no typing starts
// and no run completes, see `assertNoUnstoppedProcess`.

/** One typing attempt, from launching Chrome to reading back the page. */
export const ATTEMPT_SECONDS = 180

/**
 * Reading the page's text, selection and focus into the record of a `runOnDevice` step that failed, once
 * the attempt's own deadline settled.
 */
export const FAULT_READ_SECONDS = 30

/** The screen dump after a failed attempt. */
export const FAILURE_DUMP_SECONDS = 30

/** Stopping the uiautomator2 servers an attempt started. */
export const SERVER_CLOSE_SECONDS = 10

/** How long an adb process gets to exit after SIGTERM, and again after SIGKILL. */
export const KILL_GRACE_SECONDS = 2

/** Each adb call that stops Chrome. */
export const CHROME_ADB_SECONDS = 15

/** Each `pidof` that reads Chrome's process ids, before and after the restart between the attempts. */
export const CHROME_PID_SECONDS = 5

/**
 * Stopping Chrome between the two attempts of a `runOnDevice` call: reading its pid, the force-stop, and
 * reading the pid again until the old process is gone, which starts no read later than `CHROME_ADB_SECONDS`
 * after the force-stop, each of the three stages with an adb process's SIGTERM and SIGKILL graces.
 */
export const FRESH_RESTART_SECONDS =
  CHROME_PID_SECONDS +
  CHROME_ADB_SECONDS +
  CHROME_ADB_SECONDS +
  CHROME_PID_SECONDS +
  3 * 2 * KILL_GRACE_SECONDS

/**
 * The one `adb get-state` of a `runOnDevice` call, after an adb call failed in a way that can mean adb lost
 * the device. It decides whether a timeout counts as device offline.
 */
export const DEVICE_STATE_SECONDS = 5

/** The driver's read of `adb get-state`: the adb process's cap and both its graces. */
export const DEVICE_STATE_READ_SECONDS =
  DEVICE_STATE_SECONDS + 2 * KILL_GRACE_SECONDS

/** Stopping Chrome after the test. */
export const CLEANUP_SECONDS = CHROME_ADB_SECONDS + 5

/**
 * How long a stage that ran out of time gets to stop its device calls before the next stage starts. It
 * covers an adb process's SIGTERM and SIGKILL graces.
 */
export const JOIN_GRACE_SECONDS = 2 * KILL_GRACE_SECONDS + 1

const ATTEMPT_WORST_SECONDS =
  ATTEMPT_SECONDS +
  JOIN_GRACE_SECONDS +
  FAILURE_DUMP_SECONDS +
  JOIN_GRACE_SECONDS +
  SERVER_CLOSE_SECONDS +
  JOIN_GRACE_SECONDS

/**
 * The longest a `runOnDevice` call takes: two failed attempts, each with the read of the page after its
 * failed step, the restart that proves Chrome fresh, the one `adb get-state` a call reads and the cleanup.
 */
export const RUN_ON_DEVICE_WORST_SECONDS =
  2 * (ATTEMPT_WORST_SECONDS + FAULT_READ_SECONDS + JOIN_GRACE_SECONDS) +
  FRESH_RESTART_SECONDS +
  JOIN_GRACE_SECONDS +
  DEVICE_STATE_READ_SECONDS +
  JOIN_GRACE_SECONDS +
  CLEANUP_SECONDS +
  JOIN_GRACE_SECONDS

/**
 * The device test timeout: the worst case of one `runOnDevice` call plus one cleanup carried over
 * from a test that timed out, which the next test waits for before typing.
 */
export const DEVICE_TEST_TIMEOUT_SECONDS =
  RUN_ON_DEVICE_WORST_SECONDS + CLEANUP_SECONDS + JOIN_GRACE_SECONDS

/**
 * The global setup's `adb get-state`, which checks for a device. Stopping it after the timeout takes up to
 * `JOIN_GRACE_SECONDS` more, after which the setup fails even when the process outlived SIGKILL.
 */
export const GLOBAL_SETUP_ADB_SECONDS = 30

/** The global setup's request for the test page. */
export const GLOBAL_SETUP_PAGE_SECONDS = 5

/** Vitest's start, the collection of the file, the synchronous `afterAll` in `src/vitest/setup.ts` and its exit. */
export const VITEST_STARTUP_SECONDS = 60

/**
 * The longest a run of one device test file of `testCount` tests takes, the timeout to run it under.
 * Cutting the run off earlier would stop Vitest before its last test times out and before thumbjar's setup
 * file can name a driver fault.
 *
 * @internal
 */
export function deviceTestFileSeconds(testCount: number): number {
  return (
    testCount * DEVICE_TEST_TIMEOUT_SECONDS +
    GLOBAL_SETUP_ADB_SECONDS +
    JOIN_GRACE_SECONDS +
    GLOBAL_SETUP_PAGE_SECONDS +
    VITEST_STARTUP_SECONDS
  )
}

/**
 * `thumbjar prepare`'s stages before this change, the ANR settle, the device facts, Chrome and the soft
 * keyboard, the Japanese layout and the page check. They have no cap of their own, so the prep's deadline
 * bounds them together.
 */
export const PREP_STAGES_SECONDS = 600

/** How often the prep reads `sys.boot_completed` while it waits for the device to finish booting. */
export const BOOT_POLL_SECONDS = 2

/** The Japanese prep's boot capture: its header, the `main` buffer's size, the seed dump and logd's counts. */
export const CAPTURE_SEED_SECONDS = 15

/** Disabling Play Store, so it updates no app during the run. A failure there is only logged. */
export const SELF_UPDATE_BLOCK_SECONDS = 20

/**
 * How long after the emulator came online Gboard gets to log its Japanese dictionary load. Over 18 fresh
 * boots the load came 80 to 176 seconds after boot. One boot logged a dictionary download error and a retry
 * about 65 seconds before its load, and 360 also covers a load that needs one more such retry.
 */
export const DICTIONARY_LOAD_SECONDS = 360

/**
 * The dictionary wait's last read of the capture and the Gboard version query for its failure message,
 * after `DICTIONARY_LOAD_SECONDS`.
 */
export const DICTIONARY_WAIT_TAIL_SECONDS = 45
export const DICTIONARY_WAIT_KILL_SECONDS = 5

/** The switch to Japanese and the uncommitted `kyou` after the dictionary loaded, `dictionary.js check`. */
export const DICTIONARY_CHECK_SECONDS = 180
export const DICTIONARY_CHECK_KILL_SECONDS = 10

/** How long the prep gets to stop once it ran past its deadline. */
export const PREP_KILL_SECONDS = 10

/** The English prep's warm-up, up to three attempts at typing `hello` and Space into the page, `warmup.js`. */
export const ENGLISH_WARMUP_SECONDS = 180
/** How long the warm-up gets to stop once it ran past its deadline. */
export const ENGLISH_WARMUP_KILL_SECONDS = 10

/** Bounds for mapping the text layouts, including the Japanese number and symbol pages and time for slow key effects. */
export const KEY_WALK_SECONDS = {en: 420, ja: 1020}
export const KEY_WALK_KILL_SECONDS = 10

/**
 * The longest `thumbjar prepare` runs for `keyboard`, its kill-after included, so the time a caller's prep
 * stage needs. English adds the warm-up to its stages and the Play Store block. Japanese adds the boot
 * capture before its deadline and the dictionary wait and check, and the wait ends
 * `DICTIONARY_LOAD_SECONDS` after the emulator came online, which the stages before it already cover, or
 * with one last read when they ran past it.
 *
 * @internal
 */
export function prepWorstSeconds(keyboard: 'ja' | 'en'): number {
  const english =
    SELF_UPDATE_BLOCK_SECONDS +
    KILL_GRACE_SECONDS +
    PREP_STAGES_SECONDS +
    PREP_KILL_SECONDS +
    KEY_WALK_SECONDS[keyboard] +
    KEY_WALK_KILL_SECONDS
  if (keyboard === 'en') {
    return english + ENGLISH_WARMUP_SECONDS + ENGLISH_WARMUP_KILL_SECONDS
  }
  return (
    english -
    PREP_STAGES_SECONDS +
    Math.max(PREP_STAGES_SECONDS, DICTIONARY_LOAD_SECONDS) +
    CAPTURE_SEED_SECONDS +
    KILL_GRACE_SECONDS +
    DICTIONARY_WAIT_TAIL_SECONDS +
    DICTIONARY_WAIT_KILL_SECONDS +
    DICTIONARY_CHECK_SECONDS +
    DICTIONARY_CHECK_KILL_SECONDS
  )
}

export function prepDeadlineSeconds(keyboard: 'ja' | 'en'): number {
  return (
    prepWorstSeconds(keyboard) -
    PREP_KILL_SECONDS -
    (keyboard === 'ja' ? CAPTURE_SEED_SECONDS + KILL_GRACE_SECONDS : 0)
  )
}

export const COMMAND_READ_SECONDS = 10
export const COMMAND_KILL_SECONDS = 5

/**
 * `thumbjar run`'s search for the file's device project: Vitest resolves the config and its projects, running the config
 * and its plugins' hooks, and closes. It usually takes about 1.5 seconds. The reader gets `COMMAND_KILL_SECONDS` to
 * stop after it.
 */
export const PAGE_URL_READ_SECONDS = 60
export const DIAGNOSTICS_SECONDS = 60
export const PREP_ADB_SECONDS = 60
export const PLAY_STORE_COMMAND_SECONDS = 8
export const PLAY_STORE_COMMAND_KILL_SECONDS = 1
export const SETTLE_SECONDS = 240
export const SETTLE_EVENT_SECONDS = 20
export const SETTLE_CLEAR_SECONDS = 10
export const SETTLE_POLL_SECONDS = 5
export const SETTLE_QUIET_SECONDS = 30
export const JAPANESE_SETUP_SECONDS = 240
export const JAPANESE_SETUP_KILL_SECONDS = 10
export const CAPTURE_WAIT_SECONDS = 20
export const CAPTURE_RETRY_SECONDS = 1
export const CAPTURE_KILL_WAIT_SECONDS = 1
export const HTTP_ATTEMPTS = 6
export const HTTP_ATTEMPT_SECONDS = 5
export const HTTP_RETRY_SECONDS = 1
export const RUN_TEST_KILL_SECONDS = 10
export const RUN_SERVER_KILL_SECONDS = 0

/** One download of the uiautomator2 server jar, its body included. The slowest seen on CI took 16. */
export const U2_JAR_ATTEMPT_SECONDS = 45

/** The downloads `thumbjar setup` tries for the jar. */
export const U2_JAR_ATTEMPTS = 3

/** The wait before the next download. The host's 504s come several in a row, so a retry waits past them. */
export const U2_JAR_RETRY_SECONDS = 15

/**
 * The longest `thumbjar setup`'s jar stage runs: every download times out, with the waits between them.
 *
 * @internal
 */
export const FETCH_U2_JAR_WORST_SECONDS =
  U2_JAR_ATTEMPTS * U2_JAR_ATTEMPT_SECONDS +
  (U2_JAR_ATTEMPTS - 1) * U2_JAR_RETRY_SECONDS

/**
 * The number of tests in a device test file, from its `thumbjar-test-count` declaration
 * or its `test(` and `test.fails(` calls at the start of a line. Declare
 * `thumbjar-test-count` when those calls do not match the tests Vitest collects,
 * for example when tests are generated in a loop.
 *
 * @public
 */
export function countDeviceTests(source: string): number {
  const declared = /^\/\/ thumbjar-test-count: ([1-9]\d*)$/m.exec(source)
  if (declared) {
    return Number(declared[1])
  }
  return source.match(/^test(\.fails)?\(/gm)?.length ?? 0
}

/**
 * How long `thumbjar run` waits for the emulator it booted to come online, finish booting and take the settings it
 * gives it after boot.
 *
 * @internal
 */
export const EMULATOR_BOOT_SECONDS = 360

/**
 * How long the process group of an emulator `thumbjar run` booted gets to exit after SIGTERM, then again after SIGKILL.
 * A cold boot with `-no-snapshot` saves no snapshot on the way out.
 */
export const EMULATOR_SIGNAL_EXIT_SECONDS = 10

/**
 * The longest `thumbjar run` takes to boot the emulator and close it when nothing is running: `adb devices` for the
 * choice, `emulator -list-avds` and `adb devices` for a free console port, each read with its time to stop and kill
 * grace, the boot wait with the settings after it, its time to stop and kill grace, and the close's SIGTERM then
 * SIGKILL. A runner with no emulator running asks no emulator its AVD name.
 *
 * @internal
 */
export const EMULATOR_START_WORST_SECONDS =
  3 * (COMMAND_READ_SECONDS + COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) +
  EMULATOR_BOOT_SECONDS +
  COMMAND_KILL_SECONDS +
  KILL_GRACE_SECONDS +
  2 * EMULATOR_SIGNAL_EXIT_SECONDS

/**
 * The longest one `thumbjar run` that boots its own emulator takes when every stage hangs to its bound:
 * the boot and close of the emulator, the cap read, the page URL read, the prep with its kill-after, the test file with
 * its kill-after, the device check and the final diagnostics, each with the time it gets to stop, plus one kill grace
 * for each of the nine `execute` calls, an upper bound because the diagnostics share one deadline. A step cap below
 * this lets the CI system cut the step off before thumbjar can report why it ended.
 *
 * @public
 */
export function runStepWorstSeconds(
  keyboard: 'ja' | 'en',
  testCount: number,
): number {
  return (
    EMULATOR_START_WORST_SECONDS +
    9 * KILL_GRACE_SECONDS +
    (COMMAND_READ_SECONDS + COMMAND_KILL_SECONDS) +
    (PAGE_URL_READ_SECONDS + COMMAND_KILL_SECONDS) +
    prepWorstSeconds(keyboard) +
    deviceTestFileSeconds(testCount) +
    RUN_TEST_KILL_SECONDS +
    (COMMAND_READ_SECONDS + COMMAND_KILL_SECONDS) +
    (DIAGNOSTICS_SECONDS + COMMAND_KILL_SECONDS)
  )
}
