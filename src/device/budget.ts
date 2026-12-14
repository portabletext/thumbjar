import {IOS_TEST_TIMEOUT_SECONDS} from '../ios/budget.ts'
import {composes} from '../keyboard.ts'
// Time bounds of one `jar(context).run()` call, in seconds. Every stage of the call is cut off at
// its bound, so the call ends within `RUN_ON_DEVICE_WORST_SECONDS` however
// the device hangs, as long as its adb processes exit on SIGKILL. After one that does not, no typing starts
// and no run completes, see `assertNoUnstoppedProcess`.

/** One typing attempt, from launching Chrome to reading back the page. */
export const ATTEMPT_SECONDS = 180

/**
 * Reading the page's text, selection and focus into the record of a step that failed in `jar(context).run()`, once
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
 * Stopping Chrome between the two attempts of a `jar(context).run()` call: reading its pid, the force-stop, and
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
 * The one `adb get-state` of a `jar(context).run()` call, after an adb call failed in a way that can mean adb lost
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
 * The longest a `jar(context).run()` call takes: two failed attempts, each with the read of the page after its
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
 * The device test timeout: the worst case of one `jar(context).run()` call plus one cleanup carried over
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
 * The longest a run of one iOS test file of `testCount` tests takes, the timeout to run it under. It is
 * {@link deviceTestFileSeconds} over the iOS test timeout, and over the iOS global setup, which asks Appium for
 * `/status` and then the page, and no `adb` for a device.
 *
 * @internal
 */
export function iosTestFileSeconds(testCount: number): number {
  return (
    testCount * IOS_TEST_TIMEOUT_SECONDS +
    2 * GLOBAL_SETUP_PAGE_SECONDS +
    VITEST_STARTUP_SECONDS
  )
}

/**
 * `thumbjar prepare`'s stages before this change, the ANR settle, the device facts, Chrome and the soft
 * keyboard, Gboard language setup and the page check. They have no cap of their own, so the prep's deadline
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
export const KEY_WALK_SECONDS = {nonComposing: 420, composing: 1020}
export const KEY_WALK_KILL_SECONDS = 10

/**
 * The longest `thumbjar prepare` runs for `keyboard`, its kill-after included, so the time a caller's prep
 * stage needs. The non-composing budget includes the English warm-up. The composing budget includes the boot
 * capture before its deadline and the dictionary wait and check, and the wait ends
 * `DICTIONARY_LOAD_SECONDS` after the emulator came online, which the stages before it already cover, or
 * with one last read when they ran past it.
 *
 * @internal
 */
export function prepWorstSeconds(keyboard: string): number {
  const composing = composes(keyboard)
  const common =
    SELF_UPDATE_BLOCK_SECONDS +
    KILL_GRACE_SECONDS +
    PREP_STAGES_SECONDS +
    PREP_KILL_SECONDS +
    KEY_WALK_SECONDS[composing ? 'composing' : 'nonComposing'] +
    KEY_WALK_KILL_SECONDS
  if (!composing) {
    return common + ENGLISH_WARMUP_SECONDS + ENGLISH_WARMUP_KILL_SECONDS
  }
  return (
    common -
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

export function prepDeadlineSeconds(keyboard: string): number {
  return (
    prepWorstSeconds(keyboard) -
    PREP_KILL_SECONDS -
    (composes(keyboard) ? CAPTURE_SEED_SECONDS + KILL_GRACE_SECONDS : 0)
  )
}

export const COMMAND_READ_SECONDS = 10
export const COMMAND_KILL_SECONDS = 5

/**
 * `thumbjar run`'s search for the file's device project: Vitest resolves the config and its projects, running the config
 * and its plugins' hooks, collects the file's tests in the project that includes it, and closes. It usually takes about
 * 2 seconds. The reader gets `COMMAND_KILL_SECONDS` to stop after it.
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
/** How long the child `thumbjar run` started gets to stop once the run's own deadline or a signal ends it. */
export const RUN_COMMAND_KILL_SECONDS = 10
export const RUN_SERVER_KILL_SECONDS = 0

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
 * The longest one attempt of `thumbjar run` that boots its own emulator takes for a file of `testCount` tests when every
 * stage hangs to its bound: the boot and close of the emulator, the config read with the collection of the tests, the
 * prep with its kill-after, the test file with its kill-after, the device check and the final diagnostics, each with the
 * time it gets to stop, plus one kill grace for each of the eight `execute` calls, an upper bound because the
 * diagnostics share one deadline.
 *
 * @internal
 */
export function runAttemptWorstSeconds(
  keyboard: string,
  testCount: number,
): number {
  return (
    EMULATOR_START_WORST_SECONDS +
    8 * KILL_GRACE_SECONDS +
    (PAGE_URL_READ_SECONDS + COMMAND_KILL_SECONDS) +
    prepWorstSeconds(keyboard) +
    deviceTestFileSeconds(testCount) +
    RUN_COMMAND_KILL_SECONDS +
    (COMMAND_READ_SECONDS + COMMAND_KILL_SECONDS) +
    (DIAGNOSTICS_SECONDS + COMMAND_KILL_SECONDS)
  )
}

/**
 * `thumbjar run`'s own deadline for the whole command, the retry included. Each stage has its own bound below it; this
 * one keeps the command inside a CI step's fixed `timeout-minutes: 200` however many tests the file has. Once it
 * passes, the run stops the stage it is in, closes the emulator it booted and exits 1, which takes well under the
 * 5 minutes left.
 *
 * @internal
 */
export const RUN_DEADLINE_SECONDS = 195 * 60

/**
 * How long `thumbjar run` waits for the simulator it boots to come up and for `simctl bootstatus -b` to report it
 * finished booting, each of the two boots the keyboard seeding needs. The first boot on a hosted macOS runner has
 * taken up to 330 seconds, and the second 52 to 89.
 *
 * @internal
 */
export const SIMULATOR_BOOT_SECONDS = 900

/** Each `simctl` call that is not a boot: the device list, the shutdown, the screenshot and `defaults`. */
export const SIMCTL_SECONDS = 300

/** How long `thumbjar run` waits for the Simulator.app it opened to appear in the process list, polling each second. */
export const SIMULATOR_APP_SECONDS = 60
export const SIMULATOR_APP_POLL_SECONDS = 1

/** How long Appium gets to answer `/status` after `thumbjar run` started it, polling every `APPIUM_POLL_SECONDS`. */
export const APPIUM_START_SECONDS = 120
export const APPIUM_POLL_SECONDS = 2

/** One request to Appium's `/status`, the check for a server that is already there and each poll after a start. */
export const APPIUM_STATUS_SECONDS = 5

/**
 * The longest `thumbjar run` takes to get a simulator ready and close it when none is booted: the device list, the
 * read of its keyboards, the shutdown, the plist writes, both boots with their `bootstatus`, the Simulator.app wait,
 * the Appium start and the shutdown at the end, each with its time to stop and kill grace.
 *
 * @internal
 */
export const SIMULATOR_START_WORST_SECONDS =
  12 * (SIMCTL_SECONDS + COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) +
  2 * (SIMULATOR_BOOT_SECONDS + COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) +
  SIMULATOR_APP_SECONDS +
  APPIUM_START_SECONDS

/**
 * The longest one attempt of `thumbjar run` on the simulator takes for a file of `testCount` tests when every stage
 * hangs to its bound: getting the simulator ready and closing it, the config read with the collection of the tests,
 * the test file with its kill-after, the device check and the screenshot after it, each with the time it gets to
 * stop, plus one kill grace for each of the four `execute` calls the simulator's own stages do not already count.
 *
 * @internal
 */
export function iosAttemptWorstSeconds(testCount: number): number {
  return (
    SIMULATOR_START_WORST_SECONDS +
    4 * KILL_GRACE_SECONDS +
    (PAGE_URL_READ_SECONDS + COMMAND_KILL_SECONDS) +
    iosTestFileSeconds(testCount) +
    RUN_COMMAND_KILL_SECONDS +
    (SIMCTL_SECONDS + COMMAND_KILL_SECONDS) +
    (DIAGNOSTICS_SECONDS + COMMAND_KILL_SECONDS)
  )
}
