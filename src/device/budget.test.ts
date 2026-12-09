import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {describe, expect, test} from 'vitest'
import {IOS_TEST_TIMEOUT_SECONDS} from '../ios/budget.ts'
import {prepDeadlines} from '../prepare/prepare.ts'
import {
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
  iosTestFileSeconds,
  KILL_GRACE_SECONDS,
  PREP_KILL_SECONDS,
  PREP_STAGES_SECONDS,
  prepWorstSeconds,
  iosAttemptWorstSeconds,
  runAttemptWorstSeconds,
  RUN_DEADLINE_SECONDS,
  RUN_TEST_KILL_SECONDS,
  SIMCTL_SECONDS,
  SIMULATOR_START_WORST_SECONDS,
  DIAGNOSTICS_SECONDS,
  EMULATOR_BOOT_SECONDS,
  EMULATOR_SIGNAL_EXIT_SECONDS,
  EMULATOR_START_WORST_SECONDS,
  COMMAND_READ_SECONDS,
  SELF_UPDATE_BLOCK_SECONDS,
} from './budget.ts'

describe(deviceTestFileSeconds.name, () => {
  test("gives each test its timeout on top of the global setup and Vitest's start and exit", () => {
    expect([1, 2, 3, 4].map(deviceTestFileSeconds)).toEqual([
      761, 1422, 2083, 2744,
    ])
  })
})

describe(iosTestFileSeconds.name, () => {
  test("gives each test the iOS timeout on top of the global setup and Vitest's start and exit, and asks adb for nothing", () => {
    expect([1, 2, 3, 4].map(iosTestFileSeconds)).toEqual([
      1570, 3070, 4570, 6070,
    ])
  })

  test('covers the timeout one iOS test may take, which a cap below it would cut off', () => {
    expect(
      iosTestFileSeconds(1) - IOS_TEST_TIMEOUT_SECONDS,
    ).toBeGreaterThanOrEqual(0)
  })
})

describe('the worst case of a call', () => {
  test('gives a `jar(context).run()` call 636 for its reads after a fault, its fresh Chrome and its device state, and the test timeout covers it', () => {
    expect({
      run: RUN_ON_DEVICE_WORST_SECONDS,
      parts: {
        faultReads: 2 * (FAULT_READ_SECONDS + JOIN_GRACE_SECONDS),
        restart: FRESH_RESTART_SECONDS,
        deviceState: DEVICE_STATE_READ_SECONDS + JOIN_GRACE_SECONDS,
      },
      testTimeout: DEVICE_TEST_TIMEOUT_SECONDS,
    }).toEqual({
      run: 636,
      parts: {faultReads: 70, restart: 52, deviceState: 14},
      testTimeout: 661,
    })
  })
})

describe(prepWorstSeconds.name, () => {
  test('gives English the 600 seconds of its stages, Play Store block and warm-up, 1252 seconds with the kill-after', () => {
    expect({
      prep: prepWorstSeconds('en-US'),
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
      prep: prepWorstSeconds('ja-JP'),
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
      deadlines: [
        prepDeadlines.prep.composing,
        prepDeadlines.prep.nonComposing,
      ],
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

describe(runAttemptWorstSeconds.name, () => {
  test('adds the boot, the config read with the collection of the tests, the prep, the test file, the device check, the diagnostics and the close, each with its time to stop', () => {
    expect({
      en1: runAttemptWorstSeconds('en-US', 1),
      ja5: runAttemptWorstSeconds('ja-JP', 5),
      en7: runAttemptWorstSeconds('en-US', 7),
    }).toEqual({en1: 2622, ja5: 5933, en7: 6588})
  })
})

describe(iosAttemptWorstSeconds.name, () => {
  test('adds the simulator it gets ready and closes, the config read, the test file, the device check and the screenshot, each with its time to stop', () => {
    expect({
      one: iosAttemptWorstSeconds(1),
      five: iosAttemptWorstSeconds(5),
      parts: {
        simulator: SIMULATOR_START_WORST_SECONDS,
        configRead: PAGE_URL_READ_SECONDS + COMMAND_KILL_SECONDS,
        tests: iosTestFileSeconds(1) + RUN_TEST_KILL_SECONDS,
        check: SIMCTL_SECONDS + COMMAND_KILL_SECONDS,
        screenshot: DIAGNOSTICS_SECONDS + COMMAND_KILL_SECONDS,
      },
    }).toEqual({
      one: 7701,
      five: 13701,
      parts: {
        simulator: 5678,
        configRead: 65,
        tests: 1580,
        check: 305,
        screenshot: 65,
      },
    })
  })

  test('adds one iOS test timeout per test, and nothing else that depends on the count', () => {
    expect(iosAttemptWorstSeconds(9) - iosAttemptWorstSeconds(8)).toEqual(
      IOS_TEST_TIMEOUT_SECONDS,
    )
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

test('adds one test timeout per test, and nothing else that depends on the count', () => {
  expect(
    runAttemptWorstSeconds('en-US', 9) - runAttemptWorstSeconds('en-US', 8),
  ).toEqual(DEVICE_TEST_TIMEOUT_SECONDS)
})

test('charges the config read its deadline and its time to stop', () => {
  expect(PAGE_URL_READ_SECONDS + COMMAND_KILL_SECONDS).toEqual(65)
})

describe('the run step timeout', () => {
  const read = (path: string) =>
    readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  // The one `timeout-minutes` the docs give the run step: thumbjar run's own deadline plus 5 minutes to stop.
  const runStepMinutes = RUN_DEADLINE_SECONDS / 60 + 5

  test("leaves a whole worst-case attempt of thumbjar's own device test files inside thumbjar run's deadline", () => {
    // Each file's tests as `thumbjar run` counts them, by collecting them with Vitest, so a test added to either
    // file counts here too.
    const e2e = fileURLToPath(new URL('../../e2e', import.meta.url))
    const collected = (keyboard: string) => {
      const stdout = execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL('../vitest/project.ts', import.meta.url)),
          e2e,
          'vitest.config.ts',
          `tests/${keyboard}.test.ts`,
        ],
        {
          cwd: e2e,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          env: {...process.env, VITEST: 'true', TEST: 'true'},
        },
      )
      const found = JSON.parse(stdout.trimEnd().split('\n').at(-1)!) as {
        keyboard: string
        tests: number
      }
      expect(found.keyboard).toEqual(keyboard)
      return found.tests
    }
    for (const keyboard of ['ja-JP', 'en-US', 'ru-RU']) {
      expect(
        runAttemptWorstSeconds(keyboard, collected(keyboard)),
      ).toBeLessThanOrEqual(RUN_DEADLINE_SECONDS)
    }
  }, 30_000)

  test('leaves a worst-case iOS attempt of up to three tests inside the same deadline, where the simulator and the 1500-second tests cost more than the emulator and its 661-second ones', () => {
    expect({
      three: iosAttemptWorstSeconds(3) <= RUN_DEADLINE_SECONDS,
      four: iosAttemptWorstSeconds(4) <= RUN_DEADLINE_SECONDS,
    }).toEqual({three: true, four: false})
  })

  test('is the one fixed value in the workflow and the CI guide, and fits the job under GitHub’s 360-minute limit', () => {
    const workflow = read('.github/workflows/device.yml')
    const guide = read('docs/ci.md')
    // The `timeout-minutes` of each step whose command is `thumbjar run`, before or after its `run:` line.
    const stepTimeouts = (text: string) =>
      text
        .split(/\n(?= *- )/)
        .filter((step) => /run: npx (?:--no )?thumbjar run /.test(step))
        .map((step) => /timeout-minutes: (\S+)/.exec(step)?.[1])
    // Every job's own `timeout-minutes`, the one at the job's indentation.
    const jobTimeouts = (text: string) =>
      [...text.matchAll(/^ {4}timeout-minutes: (\d+)$/gm)].map((match) =>
        Number(match[1]),
      )
    const underGitHubsLimit = (text: string) => {
      const timeouts = jobTimeouts(text)
      return timeouts.length > 0 && timeouts.every((minutes) => minutes <= 360)
    }
    expect({
      runStepMinutes,
      workflow: stepTimeouts(workflow),
      guide: stepTimeouts(guide),
      workflowJobs: underGitHubsLimit(workflow),
      guideJobs: underGitHubsLimit(guide),
    }).toEqual({
      runStepMinutes: 200,
      // The Android job's run step and the iOS job's, which share the cap.
      workflow: ['200', '200'],
      guide: ['200', '200'],
      workflowJobs: true,
      guideJobs: true,
    })
  })
})

test('uses the Japanese budget by language and the non-composing budget for Russian', () => {
  expect(prepWorstSeconds('ja-Jpan-JP')).toBe(prepWorstSeconds('ja-JP'))
  expect(prepWorstSeconds('ru-RU')).toBe(prepWorstSeconds('en-US'))
})
