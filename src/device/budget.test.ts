import {readFileSync} from 'node:fs'
import {describe, expect, test} from 'vitest'
import {IOS_TEST_TIMEOUT_SECONDS} from '../ios/budget.ts'
import {prepDeadlines} from '../prepare/prepare.ts'
import {
  CAPTURE_SEED_SECONDS,
  COMMAND_KILL_SECONDS,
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
  KILL_GRACE_SECONDS,
  PREP_KILL_SECONDS,
  PREP_STAGES_SECONDS,
  prepWorstSeconds,
  iosOverheadWorstSeconds,
  runOverheadWorstSeconds,
  RUN_DEADLINE_SECONDS,
  RUN_COMMAND_KILL_SECONDS,
  SIMCTL_SECONDS,
  SIMULATOR_START_WORST_SECONDS,
  DIAGNOSTICS_SECONDS,
  EMULATOR_BOOT_SECONDS,
  EMULATOR_SIGNAL_EXIT_SECONDS,
  EMULATOR_START_WORST_SECONDS,
  COMMAND_READ_SECONDS,
  SELF_UPDATE_BLOCK_SECONDS,
} from './budget.ts'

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

describe(runOverheadWorstSeconds.name, () => {
  test('adds the boot, the prep, the time the command gets to stop, the device check, the diagnostics and the close, each with its own time to stop', () => {
    expect({
      en: runOverheadWorstSeconds('en-US'),
      ja: runOverheadWorstSeconds('ja-JP'),
      parts: {
        emulator: EMULATOR_START_WORST_SECONDS,
        prep: prepWorstSeconds('en-US'),
        commandStop: RUN_COMMAND_KILL_SECONDS,
        check: COMMAND_READ_SECONDS + COMMAND_KILL_SECONDS,
        diagnostics: DIAGNOSTICS_SECONDS + COMMAND_KILL_SECONDS,
      },
    }).toEqual({
      en: 1794,
      ja: 2461,
      parts: {
        emulator: 438,
        prep: 1252,
        commandStop: 10,
        check: 15,
        diagnostics: 65,
      },
    })
  })
})

describe(iosOverheadWorstSeconds.name, () => {
  test('adds the simulator it gets ready and closes, the time the command gets to stop, the device check, the screenshot and the reads of what it ran on, each with its own time to stop', () => {
    expect({
      overhead: iosOverheadWorstSeconds(),
      parts: {
        simulator: SIMULATOR_START_WORST_SECONDS,
        commandStop: RUN_COMMAND_KILL_SECONDS,
        check: SIMCTL_SECONDS + COMMAND_KILL_SECONDS,
        screenshot: DIAGNOSTICS_SECONDS + COMMAND_KILL_SECONDS,
        ranOn: COMMAND_READ_SECONDS + COMMAND_KILL_SECONDS,
      },
    }).toEqual({
      overhead: 6693,
      parts: {
        simulator: 6292,
        commandStop: 10,
        check: 305,
        screenshot: 65,
        ranOn: 15,
      },
    })
  })
})

describe('what the deadline leaves the command', () => {
  test('leaves a Japanese Android run about 154 minutes and an iOS run about 83, each covering several of its tests', () => {
    const android = RUN_DEADLINE_SECONDS - runOverheadWorstSeconds('ja-JP')
    const ios = RUN_DEADLINE_SECONDS - iosOverheadWorstSeconds()
    expect({
      android,
      ios,
      androidTests: Math.floor(android / DEVICE_TEST_TIMEOUT_SECONDS),
      iosTests: Math.floor(ios / IOS_TEST_TIMEOUT_SECONDS),
    }).toEqual({
      android: 9239,
      ios: 5007,
      androidTests: 13,
      iosTests: 3,
    })
  })
})

test('gives the docs the minutes the deadline leaves an iOS and a Japanese Android command', () => {
  const read = (path: string) =>
    readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  const android = RUN_DEADLINE_SECONDS - runOverheadWorstSeconds('ja-JP')
  const ios = RUN_DEADLINE_SECONDS - iosOverheadWorstSeconds()
  expect(read('docs/ci.md')).toContain(
    `about ${ios} s (~${Math.round(ios / 60)} min)`,
  )
  expect(read('docs/ci.md')).toContain(
    `about ${android} s (~${Math.round(android / 60)} min)`,
  )
  for (const path of [
    'docs/running.md',
    'skills/thumbjar/references/running.md',
    'skills/thumbjar/references/writing-tests.md',
  ]) {
    expect(read(path)).toMatch(
      new RegExp(`(?<![0-9.])${Math.round(ios / 60)} (min|on iOS)`),
    )
  }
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

describe('the run step timeout', () => {
  const read = (path: string) =>
    readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  // The one `timeout-minutes` the docs give the run step: thumbjar run's own deadline plus 5 minutes to stop.
  const runStepMinutes = RUN_DEADLINE_SECONDS / 60 + 5

  test('is the one fixed value in the workflow and the CI guide, and fits every job under GitHub’s 360-minute limit', () => {
    const workflow = read('.github/workflows/device.yml')
    const guide = read('docs/ci.md')
    // The `timeout-minutes` of each step that runs `thumbjar run`, before or after its `run:` line, where the
    // command may be folded over several lines.
    const stepTimeouts = (text: string) =>
      text
        .split(/\n(?= *- )/)
        .filter((step) => /npx (?:--no )?thumbjar run\b/.test(step))
        .map((step) => /timeout-minutes: (\S+)/.exec(step)?.[1])
    // Every job's own `timeout-minutes`, the one at the job's indentation.
    const jobTimeouts = (text: string) =>
      [...text.matchAll(/^ {4}timeout-minutes: (\d+)$/gm)].map((match) =>
        Number(match[1]),
      )
    expect({
      runStepMinutes,
      workflow: stepTimeouts(workflow),
      guide: stepTimeouts(guide),
      workflowJobs: jobTimeouts(workflow).map((minutes) => minutes <= 360),
      guideJobs: jobTimeouts(guide).map((minutes) => minutes <= 360),
    }).toEqual({
      runStepMinutes: 200,
      // The Android job's run steps, on the page it serves and on the page Vite serves, and the iOS job's,
      // which share the cap.
      workflow: ['200', '200', '200', '200'],
      guide: ['200', '200'],
      // One entry per job, Android's and iOS's, so a job whose cap the pattern misses fails here.
      workflowJobs: [true, true],
      guideJobs: [true, true],
    })
  })
})

test('uses the Japanese budget by language and the non-composing budget for Russian', () => {
  expect(prepWorstSeconds('ja-Jpan-JP')).toBe(prepWorstSeconds('ja-JP'))
  expect(prepWorstSeconds('ru-RU')).toBe(prepWorstSeconds('en-US'))
})
