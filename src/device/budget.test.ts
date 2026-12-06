import {describe, expect, test} from 'vitest'
import {prepDeadlines} from '../prepare/prepare.ts'
import {
  countDeviceTests,
  CAPTURE_SEED_SECONDS,
  COMMAND_KILL_SECONDS,
  PAGE_URL_READ_SECONDS,
  DEVICE_STATE_READ_SECONDS,
  DEVICE_TEST_TIMEOUT_SECONDS,
  FAULT_READ_SECONDS,
  FRESH_RESTART_SECONDS,
  JOIN_GRACE_SECONDS,
  RUN_ON_DEVICE_WORST_SECONDS,
  ENGLISH_WARMUP_SECONDS,
  ENGLISH_WARMUP_KILL_SECONDS,
  DICTIONARY_CHECK_KILL_SECONDS,
  DICTIONARY_CHECK_SECONDS,
  DICTIONARY_LOAD_SECONDS,
  DICTIONARY_WAIT_KILL_SECONDS,
  DICTIONARY_WAIT_TAIL_SECONDS,
  deviceTestFileSeconds,
  FETCH_U2_JAR_WORST_SECONDS,
  KILL_GRACE_SECONDS,
  PREP_KILL_SECONDS,
  PREP_STAGES_SECONDS,
  prepWorstSeconds,
  runStepWorstSeconds,
  EMULATOR_BOOT_SECONDS,
  EMULATOR_SIGNAL_EXIT_SECONDS,
  EMULATOR_START_WORST_SECONDS,
  COMMAND_READ_SECONDS,
  SELF_UPDATE_BLOCK_SECONDS,
  U2_JAR_ATTEMPT_SECONDS,
  U2_JAR_ATTEMPTS,
  U2_JAR_RETRY_SECONDS,
} from './budget.ts'

describe(deviceTestFileSeconds.name, () => {
  test("gives each test its timeout on top of the global setup and Vitest's start and exit", () => {
    expect([1, 2, 3, 4].map(deviceTestFileSeconds)).toEqual([
      761, 1422, 2083, 2744,
    ])
  })
})

describe('the worst case of a call', () => {
  test('gives a `runOnDevice` call 636 for its reads after a fault, its fresh Chrome and its device state, and the test timeout covers it', () => {
    expect({
      runOnDevice: RUN_ON_DEVICE_WORST_SECONDS,
      parts: {
        faultReads: 2 * (FAULT_READ_SECONDS + JOIN_GRACE_SECONDS),
        restart: FRESH_RESTART_SECONDS,
        deviceState: DEVICE_STATE_READ_SECONDS + JOIN_GRACE_SECONDS,
      },
      testTimeout: DEVICE_TEST_TIMEOUT_SECONDS,
    }).toEqual({
      runOnDevice: 636,
      parts: {faultReads: 70, restart: 52, deviceState: 14},
      testTimeout: 661,
    })
  })
})

describe(prepWorstSeconds.name, () => {
  test('gives English the 600 seconds of its stages, Play Store block and warm-up, 1252 seconds with the kill-after', () => {
    expect({
      prep: prepWorstSeconds('en'),
      parts: {
        stages: PREP_STAGES_SECONDS,
        warmup: ENGLISH_WARMUP_SECONDS + ENGLISH_WARMUP_KILL_SECONDS,
        selfUpdateBlock: SELF_UPDATE_BLOCK_SECONDS + KILL_GRACE_SECONDS,
        kill: PREP_KILL_SECONDS,
      },
    }).toEqual({
      prep: 1252,
      parts: {stages: 600, warmup: 190, selfUpdateBlock: 22, kill: 10},
    })
  })

  test('adds the boot capture and the Japanese dictionary wait and check for Japanese, whose 600 seconds of stages also cover the load window from boot, 1919 seconds with the kill-after', () => {
    expect({
      prep: prepWorstSeconds('ja'),
      parts: {
        stages: PREP_STAGES_SECONDS,
        bootCapture: CAPTURE_SEED_SECONDS + KILL_GRACE_SECONDS,
        selfUpdateBlock: SELF_UPDATE_BLOCK_SECONDS + KILL_GRACE_SECONDS,
        dictionaryLoad: DICTIONARY_LOAD_SECONDS,
        dictionaryWaitTail:
          DICTIONARY_WAIT_TAIL_SECONDS + DICTIONARY_WAIT_KILL_SECONDS,
        dictionaryCheck:
          DICTIONARY_CHECK_SECONDS + DICTIONARY_CHECK_KILL_SECONDS,
        kill: PREP_KILL_SECONDS,
      },
    }).toEqual({
      prep: 1919,
      parts: {
        stages: 600,
        bootCapture: 17,
        selfUpdateBlock: 22,
        dictionaryLoad: 360,
        dictionaryWaitTail: 50,
        dictionaryCheck: 190,
        kill: 10,
      },
    })
  })

  test('runs Japanese prep for 1892 seconds after its 17-second boot capture and English prep for 1242, each with its kill-after, and each new stage under the caps the prep sums', () => {
    expect({
      deadlines: [prepDeadlines.prep.ja, prepDeadlines.prep.en],
      prep: [prepDeadlines.prep.killAfter],
      bootCapture: [
        prepDeadlines.bootCapture.killAfter,
        prepDeadlines.bootCapture.seconds,
      ],
      selfUpdateBlock: [
        prepDeadlines.selfUpdateBlock.killAfter,
        prepDeadlines.selfUpdateBlock.seconds,
      ],
      dictionaryLoad: [prepDeadlines.dictionaryLoad],
      dictionaryWait: [
        prepDeadlines.dictionaryWait.killAfter,
        prepDeadlines.dictionaryWait.seconds,
      ],
      dictionaryCheck: [
        prepDeadlines.dictionaryCheck.killAfter,
        prepDeadlines.dictionaryCheck.seconds,
      ],
    }).toEqual({
      deadlines: [1892, 1242],
      prep: [PREP_KILL_SECONDS],
      bootCapture: [KILL_GRACE_SECONDS, CAPTURE_SEED_SECONDS],
      selfUpdateBlock: [KILL_GRACE_SECONDS, SELF_UPDATE_BLOCK_SECONDS],
      dictionaryLoad: [DICTIONARY_LOAD_SECONDS],
      dictionaryWait: [
        DICTIONARY_WAIT_KILL_SECONDS,
        DICTIONARY_WAIT_TAIL_SECONDS,
      ],
      dictionaryCheck: [
        DICTIONARY_CHECK_KILL_SECONDS,
        DICTIONARY_CHECK_SECONDS,
      ],
    })
  })
})

describe("`thumbjar setup`'s jar stage", () => {
  test('is bounded at three downloads of 45 seconds, 15 apart, 165 seconds', () => {
    expect({
      attempts: U2_JAR_ATTEMPTS,
      attempt: U2_JAR_ATTEMPT_SECONDS,
      retry: U2_JAR_RETRY_SECONDS,
      worst: FETCH_U2_JAR_WORST_SECONDS,
    }).toEqual({attempts: 3, attempt: 45, retry: 15, worst: 165})
  })
})

describe(countDeviceTests.name, () => {
  test('counts top-level tests, failing ones included, and nothing nested or in comments', () => {
    expect(
      countDeviceTests(
        "test('a', () => {})\n// test('b')\ntest.fails('c', () => {\n  test('d')\n})\n",
      ),
    ).toEqual(2)
  })
})

test('accepts a declared count for data-driven device suites', () => {
  expect(
    countDeviceTests('// thumbjar-test-count: 13\nFeature({featureText})'),
  ).toEqual(13)
})

describe(runStepWorstSeconds.name, () => {
  test('adds the boot, the page URL read, the prep, the test file, the device check, the diagnostics and the close, each with its time to stop', () => {
    expect({
      en9: runStepWorstSeconds('en', 9),
      ja3: runStepWorstSeconds('ja', 3),
      en1: runStepWorstSeconds('en', 1),
      ja4: runStepWorstSeconds('ja', 4),
      en5: runStepWorstSeconds('en', 5),
      en6: runStepWorstSeconds('en', 6),
      ja5: runStepWorstSeconds('ja', 5),
    }).toEqual({
      en9: 7927,
      ja3: 4628,
      en1: 2639,
      ja4: 5289,
      en5: 5283,
      en6: 5944,
      ja5: 5950,
    })
  })
})

test("counts thumbjar run's own boot and close of the emulator, where the emulator runner's setup was", () => {
  expect(EMULATOR_START_WORST_SECONDS).toEqual(
    // `adb devices` for the choice, `emulator -list-avds` and `adb devices` for a free console port, each read with
    // its time to stop and kill grace.
    3 * (COMMAND_READ_SECONDS + COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) +
      // The boot wait, the post-boot settings inside it, with its time to stop and kill grace.
      EMULATOR_BOOT_SECONDS +
      COMMAND_KILL_SECONDS +
      KILL_GRACE_SECONDS +
      // The close, SIGTERM then SIGKILL.
      2 * EMULATOR_SIGNAL_EXIT_SECONDS,
  )
  expect(EMULATOR_START_WORST_SECONDS).toEqual(438)
})

test('includes the kill grace of the nine execute calls after the boot', () => {
  expect(runStepWorstSeconds('en', 9) - 7471).toEqual(
    EMULATOR_START_WORST_SECONDS + 9 * KILL_GRACE_SECONDS,
  )
})

test('charges the page URL read its deadline and its time to stop', () => {
  expect(PAGE_URL_READ_SECONDS + COMMAND_KILL_SECONDS).toEqual(65)
})
