import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, test, vi} from 'vitest'
import packageJson from '../package.json' with {type: 'json'}
import {runOnDevice, slug} from './driver.ts'
import {FIELD_BOUNDARY} from './gboard/typing.ts'
import {runSuite} from './testing.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const EVERY_OUTCOME = 'src/fixtures/suites/every-outcome.ts'

const EN_CONTEXT = {
  thumbjar: {
    version: 2,
    device: 'android',
    keyboard: 'en',
    page: 'editor.html',
  },
} as const
const JA_CONTEXT = {
  thumbjar: {
    version: 2,
    device: 'android',
    keyboard: 'ja',
    page: 'editor.html',
  },
} as const

/** Vitest's error for a test that ran past its timeout of `ms`. */
function testTimedOut(ms: number): string {
  return `Test timed out in ${ms}ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".`
}

/** Each test's name, outcome and reason in `<out>/verdict.json`. */
function verdictOutcomes(out: string): unknown {
  return (
    JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')) as {
      tests: Array<{name: string; outcome?: string; reason?: string}>
    }
  ).tests.map(({name, outcome, reason}) => ({name, outcome, reason}))
}

describe(runOnDevice.name, () => {
  test('stops a hung failure dump before the retry starts', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/retried-typing.ts',
        setupFiles: ['src/fixtures/suites/dump-hangs.ts'],
        testTimeout: 15_000,
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A call with its options first throws before the device',
          state: 'passed',
        },
        {name: 'Scenario: Typing kyou after a driver fault', state: 'passed'},
      ],
    })
  }, 30_000)

  test('records each call against the test whose context it takes, while another test is current', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/concurrent-type.ts',
        setupFiles: [
          'src/fixtures/suites/typing-loses-first-character.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: First type resumes while the second test is current',
          state: 'passed',
        },
        {
          name: 'Scenario: Second type of the concurrent tests',
          state: 'passed',
        },
        {
          name: 'Scenario: First type resumes while the other suite is current',
          state: 'passed',
        },
        {name: 'Scenario: Second type of the sibling suites', state: 'passed'},
      ],
    })
  }, 30_000)

  test('keeps the no-driver-call guard quiet for `test.fails` tests that overlap, each run owned by its own test', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/sibling-suites-fails.ts',
        setupFiles: [
          'src/fixtures/suites/typing-loses-first-character.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {name: 'Scenario: First type', state: 'passed'},
        {name: 'Scenario: Second type', state: 'passed'},
      ],
    })
  }, 30_000)
})

describe('an exception in the page', () => {
  test('ends the call without a retry and fails the file of a test.fails test with the exception', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/page-throws-in-empty-block.ts',
        setupFiles: [
          'src/fixtures/suites/page-throws-once.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        `The page threw while the driver typed, which can be an editor failure, so it is not retried: "Scenario: The editor throws while kyou is typed into an empty block": Uncaught in \`${FIELD_BOUNDARY.slice(0, 60)}\`: Error: getSnapshot failed.`,
      ],
      tests: [
        {
          name: 'Scenario: The editor throws while kyou is typed into an empty block',
          state: 'passed',
        },
      ],
    })
  }, 30_000)
})

describe('an adb process that outlives SIGKILL', () => {
  test('stops the call before the retry when it is left by the Chrome restart, and fails the file', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/chrome-restart-outlives-sigkill.ts',
        setupFiles: [
          'src/fixtures/suites/adb-outlives-sigkill-once.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'adb shell am force-stop com.android.chrome (pid 4242) outlived SIGKILL and may still have touched the device during later tests, so no result in this file can be trusted.',
      ],
      tests: [
        {
          name: 'Scenario: Stopping Chrome for the retry leaves an adb process that outlives SIGKILL',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('fails the file of a test.fails test when it is left by the final cleanup, and stops every later call', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/cleanup-outlives-sigkill.ts',
        setupFiles: [
          'src/fixtures/suites/adb-outlives-sigkill-once.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'adb shell am force-stop com.android.chrome (pid 4242) outlived SIGKILL and may still have touched the device during later tests, so no result in this file can be trusted.',
      ],
      tests: [
        {
          name: 'Scenario: Stopping Chrome after typing leaves an adb process that outlives SIGKILL',
          state: 'passed',
        },
        {name: 'Scenario: The next test types nothing', state: 'passed'},
      ],
    })
  }, 30_000)
})

describe('a test.fails device test with the device setup file', () => {
  test('fails its file when the test times out while the driver still types', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    vi.stubEnv('THUMBJAR_OUT_DIR', out)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/failing-empty-block.ts',
        setupFiles: [
          'src/fixtures/suites/typing-hangs.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 1_000,
        provide: JA_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({result, verdict: verdictOutcomes(out)}).toEqual({
      result: {
        file: 'failed',
        errors: [
          'The driver never returned a result and cleaned up in "Scenario: Typing kyou into an empty block", the test timed out or its cleanup failed. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
        ],
        tests: [
          {name: 'Scenario: Typing kyou into an empty block', state: 'passed'},
        ],
      },
      verdict: [
        {
          name: 'Scenario: Typing kyou into an empty block',
          outcome: 'driver fault',
          // The abort reason, written before the driver's cleanup settled.
          reason: testTimedOut(1_000),
        },
      ],
    })
  }, 30_000)

  test('fails its file when stopping Chrome after typing hangs until the test times out', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    vi.stubEnv('THUMBJAR_OUT_DIR', out)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/failing-empty-block.ts',
        setupFiles: [
          'src/fixtures/suites/chrome-stop-hangs.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 1_000,
        provide: JA_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({result, verdict: verdictOutcomes(out)}).toEqual({
      result: {
        file: 'failed',
        errors: [
          'The driver never returned a result and cleaned up in "Scenario: Typing kyou into an empty block", the test timed out or its cleanup failed. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
        ],
        tests: [
          {name: 'Scenario: Typing kyou into an empty block', state: 'passed'},
        ],
      },
      verdict: [
        {
          name: 'Scenario: Typing kyou into an empty block',
          outcome: 'driver fault',
          // The abort reason, written before the driver's cleanup settled.
          reason: testTimedOut(1_000),
        },
      ],
    })
  }, 30_000)

  test('fails its file when the test times out and Chrome finishes stopping during the next test', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    vi.stubEnv('THUMBJAR_OUT_DIR', out)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/timeout-then-late-cleanup.ts',
        setupFiles: [
          'src/fixtures/suites/chrome-stop-finishes-late.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({result, verdict: verdictOutcomes(out)}).toEqual({
      result: {
        file: 'failed',
        errors: [
          'The driver never returned a result and cleaned up in "Scenario: Typing kyou into an empty block times out while Chrome stops", the test timed out or its cleanup failed. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
        ],
        tests: [
          {
            name: 'Scenario: Typing kyou into an empty block times out while Chrome stops',
            state: 'passed',
          },
          {
            name: 'Scenario: Chrome finishes stopping during the next test',
            state: 'passed',
          },
        ],
      },
      verdict: [
        {
          name: 'Scenario: Typing kyou into an empty block times out while Chrome stops',
          outcome: 'driver fault',
          // The abort reason, written before the driver's cleanup settled.
          reason: testTimedOut(500),
        },
        {
          name: 'Scenario: Chrome finishes stopping during the next test',
          outcome: 'passed',
        },
      ],
    })
  }, 30_000)

  test('fails its file when the driver faults on both attempts', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/failing-empty-block.ts',
        setupFiles: [
          'src/fixtures/suites/typing-faults-twice.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'The driver ended on a driver fault in "Scenario: Typing kyou into an empty block". These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {name: 'Scenario: Typing kyou into an empty block', state: 'passed'},
      ],
    })
  }, 30_000)

  test('counts a failed editor assertion after a recovered driver fault as the expected failure', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/failing-empty-block.ts',
        setupFiles: [
          'src/fixtures/suites/typing-faults-once.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {name: 'Scenario: Typing kyou into an empty block', state: 'passed'},
      ],
    })
  }, 30_000)

  test('counts a failed editor assertion as the expected failure, and fails a plain test with the same result', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/empty-block-and-existing-text.ts',
        setupFiles: [
          'src/fixtures/suites/typing-loses-first-character.ts',
          'src/vitest/setup.ts',
        ],
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [],
      tests: [
        {name: 'Scenario: Typing kyou into an empty block', state: 'passed'},
        {name: 'Scenario: Typing kyou after existing text', state: 'failed'},
      ],
    })
  }, 30_000)
})

describe(runOnDevice.name, () => {
  test('retries a driver fault before input, and skips a case with a step Gboard cannot drive before the device', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/retried-run.ts',
        setupFiles: ['src/fixtures/suites/run-faults-once.ts'],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A call without the test context throws before its steps are checked',
          state: 'passed',
        },
        {
          name: 'Scenario: A call with its options first throws before its steps are checked',
          state: 'passed',
        },
        {
          name: 'Scenario: Pressing Enter after a driver fault',
          state: 'passed',
        },
        {
          name: 'Scenario: A candidate on the English keyboard is unsupported and never reaches the device',
          state: 'skipped',
          note: "Gboard cannot drive step 1 (compose): committing with a candidate needs keyboard 'ja', Gboard's English layout shows no conversion candidates",
        },
        {
          name: 'Scenario: Letters without a key, after a step Gboard drives, are unsupported and never reach the device',
          state: 'skipped',
          note: "Gboard cannot drive step 2 (compose): '💥' has no key on Gboard's letter page, which only maps a to z",
        },
        {
          name: 'Scenario: An empty slot before a step Gboard drives is unsupported and never reaches the device',
          state: 'skipped',
          note: 'Gboard cannot drive step 1: None is not a step',
        },
        {
          name: 'Scenario: The device saw only the case Gboard can drive',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('fails the file for a `test.fails` test that ends before any driver call, matching per test and not per name', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/setup-throws-before-driver.ts',
        setupFiles: [
          'src/fixtures/suites/run-faults-once.ts',
          'src/vitest/setup.ts',
        ],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'No driver call was recorded for "Scenario: Typing after a setup that throws", "Scenario: Same name". These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {
          name: 'Scenario: Typing after a setup that throws',
          state: 'passed',
        },
        {name: 'Scenario: Same name', state: 'passed'},
        {name: 'Scenario: Same name', state: 'passed'},
      ],
    })
  }, 30_000)

  test("fails a case whose step fails on both attempts with the last attempt's step records in its error", async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/failing-steps.ts',
        setupFiles: ['src/fixtures/suites/run-step-faults.ts'],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: Backspace, Enter and Backspace fail before any input, then on Enter in the retry',
          state: 'passed',
        },
        {
          name: 'Scenario: Enter fails before the first step on both attempts',
          state: 'passed',
        },
        {
          name: 'Scenario: The page throws after Backspace, ending the call without a retry',
          state: 'passed',
        },
        {
          name: 'Scenario: A step error thrown again before the first step of the retry is unchanged',
          state: 'passed',
        },
        {
          name: 'Scenario: An error thrown by a step in two calls carries only the records of each call',
          state: 'passed',
        },
        {
          name: 'Scenario: A frozen step error is the cause of the error with the records',
          state: 'passed',
        },
        {
          name: 'Scenario: A step that throws a string fails with the string and the records',
          state: 'passed',
        },
        {
          name: 'Scenario: A step that throws a value whose `toString` throws fails with that value as the cause',
          state: 'passed',
        },
        {
          name: 'Scenario: A step error whose `message` getter throws is the cause of the error with the records',
          state: 'passed',
        },
        {
          name: 'Scenario: A step error whose `message` is an object whose `toString` throws is the cause of the error with the records',
          state: 'passed',
        },
        {
          name: 'Scenario: A step error whose `message` is a Symbol fails with its description and the records',
          state: 'passed',
        },
        {
          name: 'Scenario: A step that throws NaN fails with NaN and the records',
          state: 'passed',
        },
        {
          name: 'Scenario: A step that throws a revoked Proxy is retried as a driver fault',
          state: 'passed',
        },
        {
          name: 'Scenario: A step that throws a revoked Proxy after input fails with the Proxy as the cause',
          state: 'passed',
        },
        {
          name: 'Scenario: An abort reason whose `toString` throws is the error of a call aborted during the retry',
          state: 'passed',
        },
        {
          name: 'Scenario: An abort reason whose `message` is a Symbol is the error of a call aborted during the retry',
          state: 'passed',
        },
        {
          name: 'Scenario: A step whose `toJSON` throws fails with the step error and the records',
          state: 'passed',
        },
        {
          name: 'Scenario: The page throws after a step whose `toJSON` throws, ending the call without a retry',
          state: 'passed',
        },
        {
          name: 'Scenario: The page throws after a step whose `toJSON` throws only once, and the call is not retried into a success',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('skips only the concurrent test that called it with a case Gboard cannot drive', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/concurrent-unsupported.ts',
        setupFiles: ['src/vitest/setup.ts'],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [],
      tests: [
        {
          name: 'Scenario: An unsupported case in a concurrent test skips that test',
          state: 'skipped',
          note: "Gboard cannot drive step 1 (compose): '💥' has no key on Gboard's letter page, which only maps a to z",
        },
        {
          name: 'Scenario: A concurrent test fails its own assertion',
          state: 'failed',
        },
      ],
    })
  }, 30_000)

  test('drives the calls of two concurrent tests one at a time, each under its own test', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/concurrent-runs.ts',
        setupFiles: [
          'src/fixtures/suites/run-records-attempts.ts',
          'src/vitest/setup.ts',
        ],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: Pressing Enter in a concurrent test',
          state: 'passed',
        },
        {
          name: 'Scenario: Pressing Backspace in a concurrent test',
          state: 'passed',
        },
        {
          name: 'Scenario: Each call drove the device on its own, under its own test',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('never skips the next test for an unsupported case reached after its own test timed out, and fails the file of that test.fails test', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/late-unsupported.ts',
        setupFiles: ['src/vitest/setup.ts'],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'The driver never returned a result and cleaned up in "Scenario: An unsupported case reached after the test timed out", the test timed out or its cleanup failed. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {
          name: 'Scenario: An unsupported case reached after the test timed out',
          state: 'passed',
        },
        {
          name: 'Scenario: The next test fails its own assertion',
          state: 'failed',
        },
      ],
    })
  }, 30_000)

  test('never drives the device for a case reached after its own test timed out, and records it against that test', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/late-supported.ts',
        setupFiles: [
          'src/fixtures/suites/run-records-attempts.ts',
          'src/vitest/setup.ts',
        ],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'The driver never returned a result and cleaned up in "Scenario: A case reached after the test timed out", the test timed out or its cleanup failed. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {
          name: 'Scenario: A case reached after the test timed out',
          state: 'passed',
        },
        {
          name: 'Scenario: The next test sees no device call and no run of its own',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('fails the file of a test.fails test whose run faults on both attempts', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/failing-run.ts',
        setupFiles: [
          'src/fixtures/suites/run-faults-twice.ts',
          'src/vitest/setup.ts',
        ],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'The driver ended on a driver fault in "Scenario: Pressing Enter in an empty block". These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {name: 'Scenario: Pressing Enter in an empty block', state: 'passed'},
      ],
    })
  }, 30_000)
})

describe('the retry of a `runOnDevice` call', () => {
  test('runs only in a Chrome proven new, never after input, and never once adb lost the device', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/run-retry-policy.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A fault before any input is retried once the old Chrome stopped and the new one runs in another process',
          state: 'passed',
        },
        {
          name: 'Scenario: A fault before any input is not retried when the old Chrome still runs after the force-stop',
          state: 'passed',
        },
        {
          name: 'Scenario: A fault before any input is not retried when the relaunched Chrome runs in the old process',
          state: 'passed',
        },
        {
          name: 'Scenario: A fault before any input is not retried when the pid of the old Chrome cannot be read',
          state: 'passed',
        },
        {
          name: 'Scenario: A fault after a key tap is inconclusive and never retried, and keeps its error and records',
          state: 'passed',
        },
        {
          name: 'Scenario: A fault right after a Delete tap is inconclusive, since Delete changes the field',
          state: 'passed',
        },
        {
          name: 'Scenario: A key tap whose reply was rejected counts as sent input, so its fault is never retried',
          state: 'passed',
        },
        {
          name: 'Scenario: A rejected Shift tap types nothing, so its fault is retried',
          state: 'passed',
        },
        {
          name: 'Scenario: A key tap the device never answers counts as sent input, so the attempt timing out is never retried',
          state: 'passed',
        },
        {
          name: "Scenario: An adb call that fails on adb's error for a lost device ends the call device offline without a retry",
          state: 'passed',
        },
        {
          name: "Scenario: A tap the adb server answers with `FAIL device offline` ends the call device offline, like the CLI's error",
          state: 'passed',
        },
        {
          name: 'Scenario: A tap whose socket to the adb server closed is no lost device, and after input it ends the call inconclusive',
          state: 'passed',
        },
        {
          name: "Scenario: The pid read failing on adb's error for a lost device ends the call device offline",
          state: 'passed',
        },
        {
          name: "Scenario: A force-stop that fails on adb's error for a lost device ends the call device offline before the restart reads a pid again, while the old Chrome still runs",
          state: 'passed',
        },
        {
          name: "Scenario: A force-stop that fails on adb's error for a lost device ends the call device offline, though later pid reads would show a fresh Chrome",
          state: 'passed',
        },
        {
          name: "Scenario: adb's lost-device error while uiautomator2 starts ends the call device offline at once, without polling it again or retrying",
          state: 'passed',
        },
        {
          name: 'Scenario: An ordinary error while uiautomator2 starts is polled again, and the call completes',
          state: 'passed',
        },
        {
          name: "Scenario: adb's lost-device error while the page loads over CDP ends the call device offline at once, without polling it again or retrying",
          state: 'passed',
        },
        {
          name: 'Scenario: An ordinary error while the page loads over CDP is polled again, and the call completes',
          state: 'passed',
        },
        {
          name: "Scenario: adb's CLI error for a lost device that a helper recognised is never read again, so a message that throws on its second read still ends the call device offline",
          state: 'passed',
        },
        {
          name: "Scenario: The adb server's wrapped `FAIL` for a lost device that a helper recognised is never read again, so a message that throws on its second read still ends the call device offline",
          state: 'passed',
        },
        {
          name: "Scenario: A step whose adb call adb's CLI lost the device on fails with that error as its cause and in its record, not the driver's own recognition of it",
          state: 'passed',
        },
        {
          name: "Scenario: A step whose adb call the adb server's `FAIL` lost the device on fails with that error as its cause and in its record, not the driver's own recognition of it",
          state: 'passed',
        },
        {
          name: "Scenario: The wait for uiautomator2 passes on a lost device a helper below it already recognised, never reading adb's error again",
          state: 'passed',
        },
        {
          name: "Scenario: The wait for the page over CDP passes on a lost device a helper below it already recognised, never reading adb's error again",
          state: 'passed',
        },
        {
          name: "Scenario: A `runOnDevice` call a compose step queues is strict for its own attempt, so adb's lost-device error while uiautomator2 starts ends it device offline",
          state: 'passed',
        },

        {
          name: 'Scenario: A pid read that times out and an `adb get-state` that answers offline end the call device offline',
          state: 'passed',
        },
        {
          name: 'Scenario: A pid read that times out while `adb get-state` answers device on stdout is inconclusive and marked answered, whatever adb wrote on stderr',
          state: 'passed',
        },
        {
          name: 'Scenario: A pid read that times out and an `adb get-state` that never answers is inconclusive and marked unconfirmed, never device offline',
          state: 'passed',
        },
        {
          name: 'Scenario: Two timeouts before any input read `adb get-state` once in the call',
          state: 'passed',
        },
        {
          name: 'Scenario: The state read answers only the failure it was read for, so a later timeout in the call is unconfirmed',
          state: 'passed',
        },
        {
          name: 'Scenario: A later failure that throws the same error object as the timeout the state read answered is unconfirmed',
          state: 'passed',
        },
        {
          name: 'Scenario: A step that throws the same error on both attempts is unconfirmed on the second, whose failure the state read never answered',
          state: 'passed',
        },
        {
          name: "Scenario: adb's CLI error for a lost device is read once to classify and quote it, so a message that throws when read again cannot reopen a retry after input",
          state: 'passed',
        },
        {
          name: "Scenario: The adb server's wrapped `FAIL` for a lost device is read once to classify and quote it, so a message that throws when read again cannot reopen a retry after input",
          state: 'passed',
        },
        {
          name: 'Scenario: a queued call leaves the strict scope before cleanup',
          state: 'passed',
        },
      ],
    })
  }, 60_000)
})

describe('the step records of a `runOnDevice` call', () => {
  test("hold the field's focus, read the page back into a failed step, fail a candidate Gboard does not offer, and type symbols on the symbol layouts", async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/run-step-records.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: "Scenario: Each step's record holds whether the field has focus, read in the same evaluation as its text and selection",
          state: 'passed',
        },
        {
          name: "Scenario: After a step fails, the page's text, selection and focus are read into its record, and the error is the step's",
          state: 'passed',
        },
        {
          name: "Scenario: The page is read into the failed step's record after the attempt timed out, on a clock of its own",
          state: 'passed',
        },
        {
          name: "Scenario: A read after the failed step that does not answer leaves its text, selection and focus unread, and the error is the step's",
          state: 'passed',
        },
        {
          name: "Scenario: A failed step read back before the test's deadline ends the call inconclusive",
          state: 'passed',
        },
        {
          name: "Scenario: A failed step whose read back is still running at the test's deadline ends the call inconclusive, and the read is stopped",
          state: 'passed',
        },
        {
          name: "Scenario: The test's deadline during a step that still runs ends the call aborted",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that times out after input, with the state read answered before the test's deadline, ends the call inconclusive and answered",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that times out after input, with the state read still running at the test's deadline, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A pid read that times out, with the state read answered before the test's deadline, ends the call inconclusive and answered",
          state: 'passed',
        },
        {
          name: "Scenario: A pid read that times out, with the state read still running at the test's deadline, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap after input, with the failure dump done before the test's deadline, ends the call inconclusive",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap after input, with the failure dump still running at the test's deadline, ends the call inconclusive",
          state: 'passed',
        },
        {
          name: "Scenario: An exception in the page, with the read of the page done before the test's deadline, ends the call on the page's exception",
          state: 'passed',
        },
        {
          name: "Scenario: An exception in the page, with the read of the page still running at the test's deadline, ends the call on the page's exception",
          state: 'passed',
        },
        {
          name: 'Scenario: The outcome of a failed attempt is recorded before any diagnostic, so one that never answers changes nothing',
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from adb's CLI, ends the call device offline from that error alone, with the state read hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from adb's CLI, ends the call device offline from that error alone, with the failure dump hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from the adb server's `FAIL`, ends the call device offline from that error alone, with the state read hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from the adb server's `FAIL`, ends the call device offline from that error alone, with the failure dump hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the state read still running at the test's deadline before the retry, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the failure dump still running at the test's deadline before the retry, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the state read answering device before the test's deadline, retries, and the deadline during the retry's restart ends the call aborted",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the state read answering offline before the test's deadline, ends the call device offline",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap before any input, with the failure dump still running at the test's deadline before the retry, ends the call on a driver fault",
          state: 'passed',
        },
        {
          name: "Scenario: A retry that refuses a Chrome that did not restart still ends the call on the first attempt's step records",
          state: 'passed',
        },
        {
          name: "Scenario: A retry whose own step fails ends the call on its own step records, not the first attempt's",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap before any input, with the failure dump done before the test's deadline, is retried and the call completes",
          state: 'passed',
        },
        {
          name: "Scenario: A test deadline that reading adb's lost-device error itself aborts still ends the call device offline, since the failure was already being classified",
          state: 'passed',
        },
        {
          name: 'Scenario: A test deadline that reading a pre-input timeout itself aborts ends the call inconclusive and unconfirmed, since the failure was already being classified',
          state: 'passed',
        },
        {
          name: 'Scenario: No diagnostic read sits between two inputs',
          state: 'passed',
        },
        {
          name: 'Scenario: A candidate Gboard offers is tapped',
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: 'Scenario: A candidate Gboard does not offer fails the step instead of committing with Space',
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: '- ' in English text is typed on Gboard's symbol layout, which the step leaves for the letters again",
          state: 'passed',
        },
        {
          name: "Scenario: ' -' in English text is typed in its order on the symbol layout, which a Space typed first on it does not leave",
          state: 'passed',
        },
        {
          name: "Scenario: '- ' in Japanese text is typed through the alphabet layout, the numeric pad and its 記号キーボード, which the step leaves for romaji again",
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: ' -' in Japanese text is typed in its order, reopening 記号キーボード from the numeric pad for each dash after a space, and the step ends on romaji",
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: '- -' in Japanese text is typed in its order, reopening 記号キーボード from the numeric pad for each dash after a space, and the step ends on romaji",
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: '-  ' in Japanese text types both spaces on the numeric pad after the dash, and the step ends on romaji",
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: ' ' in Japanese text is tapped on the numeric pad even when the dump after 数字キーボード still shows the alphabet layout",
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: ' ' in English text is tapped on the symbol layout even when the dump after Symbol keyboard still shows the letters",
          state: 'passed',
        },
        {
          name: "Scenario: '# **bold** (x)!' in English text types each symbol on the symbol layout, reopening it after Space returns Gboard to the letters",
          state: 'passed',
        },
        {
          name: 'Scenario: Hello World in English text types each capital after a tap on Shift, which Gboard releases after the letter',
          state: 'passed',
        },
        {
          name: 'Scenario: iPhone in English text types each capital after a tap on Shift, which Gboard releases after the letter',
          state: 'passed',
        },
        {
          name: 'Scenario: ABC in English text types each capital after a tap on Shift, which Gboard releases after the letter',
          state: 'passed',
        },
        {
          name: "Scenario: 'hello. world' in English text turns off the Shift Gboard turns on by itself at the start of the field and of a sentence",
          state: 'passed',
        },
        {
          name: "Scenario: 'Hello World' in English text where Gboard capitalises by itself taps Shift for no letter it already shows as a capital",
          state: 'passed',
        },
        {
          name: 'Scenario: A dump that still shows the case from before the last tap does not draw a second Shift tap',
          state: 'passed',
        },
        {
          name: 'Scenario: A dump that still shows capitals after a capital does not type the next capital without Shift',
          state: 'passed',
        },
        {
          name: "Scenario: The device test's 'Hello. world ABC' types in its case where Gboard capitalises by itself and every dump after a tap lags",
          state: 'passed',
        },
        {
          name: 'Scenario: A symbol key after which Gboard returns to the letters by itself is read off the next dump, and the symbol layout reopened for the next symbol',
          state: 'passed',
        },
        {
          name: "Scenario: '#*@ (1)' in Japanese text is typed on the numeric pad and 記号キーボード's panel, each character on the nearest that has its key, and the step ends on romaji",
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: '#*@ (1)°§1' in Japanese text scrolls the 記号キーボード panel's grid to show a key it cuts off before tapping it, its bottom row and then its top row",
          state: 'skipped',
          note: 'needs ja',
        },
        {
          name: "Scenario: A character no page of Gboard's English layout has a key for fails the step once the live dumps show no key for it, and Gboard is taken back to the letters",
          state: 'passed',
        },
        {
          name: 'Scenario: A Japanese step that fails on the 記号キーボード panel takes Gboard back to romaji, so the next call composes on it',
          state: 'skipped',
          note: 'needs ja',
        },
      ],
    })
  }, 60_000)

  test('run under ja: fail a candidate Gboard does not offer, and type symbols on the Japanese symbol layouts', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/run-step-records.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        provide: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: "Scenario: Each step's record holds whether the field has focus, read in the same evaluation as its text and selection",
          state: 'passed',
        },
        {
          name: "Scenario: After a step fails, the page's text, selection and focus are read into its record, and the error is the step's",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: The page is read into the failed step's record after the attempt timed out, on a clock of its own",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: A read after the failed step that does not answer leaves its text, selection and focus unread, and the error is the step's",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: A failed step read back before the test's deadline ends the call inconclusive",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: A failed step whose read back is still running at the test's deadline ends the call inconclusive, and the read is stopped",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: The test's deadline during a step that still runs ends the call aborted",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that times out after input, with the state read answered before the test's deadline, ends the call inconclusive and answered",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that times out after input, with the state read still running at the test's deadline, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A pid read that times out, with the state read answered before the test's deadline, ends the call inconclusive and answered",
          state: 'passed',
        },
        {
          name: "Scenario: A pid read that times out, with the state read still running at the test's deadline, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap after input, with the failure dump done before the test's deadline, ends the call inconclusive",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap after input, with the failure dump still running at the test's deadline, ends the call inconclusive",
          state: 'passed',
        },
        {
          name: "Scenario: An exception in the page, with the read of the page done before the test's deadline, ends the call on the page's exception",
          state: 'passed',
        },
        {
          name: "Scenario: An exception in the page, with the read of the page still running at the test's deadline, ends the call on the page's exception",
          state: 'passed',
        },
        {
          name: 'Scenario: The outcome of a failed attempt is recorded before any diagnostic, so one that never answers changes nothing',
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from adb's CLI, ends the call device offline from that error alone, with the state read hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from adb's CLI, ends the call device offline from that error alone, with the failure dump hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from the adb server's `FAIL`, ends the call device offline from that error alone, with the state read hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A tap that fails on adb's error for a lost device, from the adb server's `FAIL`, ends the call device offline from that error alone, with the failure dump hanging at the test's deadline",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the state read still running at the test's deadline before the retry, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the failure dump still running at the test's deadline before the retry, ends the call inconclusive and unconfirmed",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the state read answering device before the test's deadline, retries, and the deadline during the retry's restart ends the call aborted",
          state: 'passed',
        },
        {
          name: "Scenario: A timeout before any input, with the state read answering offline before the test's deadline, ends the call device offline",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap before any input, with the failure dump still running at the test's deadline before the retry, ends the call on a driver fault",
          state: 'passed',
        },
        {
          name: "Scenario: A retry that refuses a Chrome that did not restart still ends the call on the first attempt's step records",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: A retry whose own step fails ends the call on its own step records, not the first attempt's",
          state: 'passed',
        },
        {
          name: "Scenario: A rejected tap before any input, with the failure dump done before the test's deadline, is retried and the call completes",
          state: 'passed',
        },
        {
          name: "Scenario: A test deadline that reading adb's lost-device error itself aborts still ends the call device offline, since the failure was already being classified",
          state: 'passed',
        },
        {
          name: 'Scenario: A test deadline that reading a pre-input timeout itself aborts ends the call inconclusive and unconfirmed, since the failure was already being classified',
          state: 'passed',
        },
        {
          name: 'Scenario: No diagnostic read sits between two inputs',
          state: 'skipped',
          note: 'Gboard cannot drive step 3 (compose): Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
        },
        {
          name: 'Scenario: A candidate Gboard offers is tapped',
          state: 'passed',
        },
        {
          name: 'Scenario: A candidate Gboard does not offer fails the step instead of committing with Space',
          state: 'passed',
        },
        {
          name: "Scenario: '- ' in English text is typed on Gboard's symbol layout, which the step leaves for the letters again",
          state: 'skipped',
          note: 'Gboard cannot drive step 2 (compose): Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
        },
        {
          name: "Scenario: ' -' in English text is typed in its order on the symbol layout, which a Space typed first on it does not leave",
          state: 'skipped',
          note: 'Gboard cannot drive step 2 (compose): Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
        },
        {
          name: "Scenario: '- ' in Japanese text is typed through the alphabet layout, the numeric pad and its 記号キーボード, which the step leaves for romaji again",
          state: 'passed',
        },
        {
          name: "Scenario: ' -' in Japanese text is typed in its order, reopening 記号キーボード from the numeric pad for each dash after a space, and the step ends on romaji",
          state: 'passed',
        },
        {
          name: "Scenario: '- -' in Japanese text is typed in its order, reopening 記号キーボード from the numeric pad for each dash after a space, and the step ends on romaji",
          state: 'passed',
        },
        {
          name: "Scenario: '-  ' in Japanese text types both spaces on the numeric pad after the dash, and the step ends on romaji",
          state: 'passed',
        },
        {
          name: "Scenario: ' ' in Japanese text is tapped on the numeric pad even when the dump after 数字キーボード still shows the alphabet layout",
          state: 'passed',
        },
        {
          name: "Scenario: ' ' in English text is tapped on the symbol layout even when the dump after Symbol keyboard still shows the letters",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: '# **bold** (x)!' in English text types each symbol on the symbol layout, reopening it after Space returns Gboard to the letters",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: 'Scenario: Hello World in English text types each capital after a tap on Shift, which Gboard releases after the letter',
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: 'Scenario: iPhone in English text types each capital after a tap on Shift, which Gboard releases after the letter',
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: 'Scenario: ABC in English text types each capital after a tap on Shift, which Gboard releases after the letter',
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: 'hello. world' in English text turns off the Shift Gboard turns on by itself at the start of the field and of a sentence",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: 'Hello World' in English text where Gboard capitalises by itself taps Shift for no letter it already shows as a capital",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: 'Scenario: A dump that still shows the case from before the last tap does not draw a second Shift tap',
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: 'Scenario: A dump that still shows capitals after a capital does not type the next capital without Shift',
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: The device test's 'Hello. world ABC' types in its case where Gboard capitalises by itself and every dump after a tap lags",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: 'Scenario: A symbol key after which Gboard returns to the letters by itself is read off the next dump, and the symbol layout reopened for the next symbol',
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: "Scenario: '#*@ (1)' in Japanese text is typed on the numeric pad and 記号キーボード's panel, each character on the nearest that has its key, and the step ends on romaji",
          state: 'passed',
        },
        {
          name: "Scenario: '#*@ (1)°§1' in Japanese text scrolls the 記号キーボード panel's grid to show a key it cuts off before tapping it, its bottom row and then its top row",
          state: 'passed',
        },
        {
          name: "Scenario: A character no page of Gboard's English layout has a key for fails the step once the live dumps show no key for it, and Gboard is taken back to the letters",
          state: 'skipped',
          note: 'needs en',
        },
        {
          name: 'Scenario: A Japanese step that fails on the 記号キーボード panel takes Gboard back to romaji, so the next call composes on it',
          state: 'passed',
        },
      ],
    })
  }, 60_000)
})

describe('a page exception in the read of a failed step', () => {
  test('ends the call on it before and after input and on the retry, and fails the file', async () => {
    // A verdict the run already wrote: another file's entry, another project's entry for this file and
    // another project's entry for a file under its own root, which this file's entries join, this
    // project's stale entry for this file, which they replace, and the entry of a test file deleted since,
    // which is dropped.
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const entry = {platform: 'android', outcome: 'passed', artifacts: []}
    const earlier = {
      ...entry,
      project: '',
      file: EVERY_OUTCOME,
      name: 'Scenario: Passed',
    }
    const otherProject = {
      ...entry,
      platform: 'ios',
      project: 'ios',
      file: 'src/fixtures/suites/readback-page-exception.ts',
      name: 'Scenario: On iOS',
    }
    const otherRoot = {
      ...entry,
      project: 'elsewhere',
      file: 'tests/only-under-another-root.test.ts',
      name: 'Scenario: Under another root',
    }
    writeFileSync(
      join(out, 'verdict.json'),
      JSON.stringify({
        version: 1,
        thumbjar: packageJson.version,
        counts: {},
        tests: [
          earlier,
          otherProject,
          otherRoot,
          {
            ...entry,
            project: '',
            file: 'src/fixtures/suites/readback-page-exception.ts',
            name: 'Scenario: Stale',
          },
          {
            ...entry,
            project: '',
            file: 'src/fixtures/suites/deleted.ts',
            name: 'Scenario: Deleted',
          },
        ],
      }),
    )
    vi.stubEnv('THUMBJAR_FIXTURE_OUT_DIR', out)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/readback-page-exception.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }
    const verdict = JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8'))

    expect({
      counts: verdict.counts,
      tests: verdict.tests.map(
        (test: {name: string; artifacts: string[]}) =>
          ({...test, artifacts: test.artifacts.length}) as unknown,
      ),
    }).toEqual({
      counts: {
        'passed': 4,
        'failed': 3,
        'expected failure': 0,
        'inconclusive': 0,
        'device offline': 0,
        'driver fault': 0,
      },
      tests: [
        {...earlier, artifacts: 0},
        {...otherProject, artifacts: 0},
        {...otherRoot, artifacts: 0},
        ...[
          'Scenario: A page exception in the read of a step that failed before input ends the call on it',
          'Scenario: A page exception in the read of a step that failed on the retry ends the call on it',
        ].map((name) => ({
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/readback-page-exception.ts',
          name,
          outcome: 'failed',
          reason: 'Uncaught in `window.__state()`: Error: getSnapshot failed',
          firstDivergingStep: {
            index: 1,
            type: 'compose',
            status: 'failed',
            reason: 'Error: injected tap 2 was rejected',
            keys: [],
            events: [],
            textAfter: null,
          },
          taps: [
            {keys: 0, events: 0},
            {keys: 0, events: 0},
          ],
          // Each attempt whose `-` failed adds the dump `typeSymbols` read last, `-symbols-fail.xml`.
          artifacts: name.includes('retry') ? 8 : 4,
        })),
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/readback-page-exception.ts',
          name: 'Scenario: A page exception in the read of a step that failed after input ends the call on it, not inconclusive',
          outcome: 'failed',
          reason: 'Uncaught in `window.__state()`: Error: getSnapshot failed',
          firstDivergingStep: {
            index: 1,
            type: 'enter',
            status: 'failed',
            reason: 'Error: injected tap 2 was rejected',
            keys: ['Enter'],
            events: [],
            textAfter: null,
          },
          taps: [
            {keys: 0, events: 0},
            {keys: 1, events: 0},
          ],
          artifacts: 3,
        },
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/readback-page-exception.ts',
          name: 'Scenario: Another error in the read of a failed step stays a diagnostic, and the call still retries',
          outcome: 'passed',
          taps: [
            {keys: 0, events: 0},
            {keys: 1, events: 0},
          ],
          artifacts: 6,
        },
      ],
    })
    expect(result).toEqual({
      file: 'failed',
      errors: [
        'The page threw while the driver typed, which can be an editor failure, so it is not retried: "Scenario: A page exception in the read of a step that failed before input ends the call on it": Uncaught in `window.__state()`: Error: getSnapshot failed, "Scenario: A page exception in the read of a step that failed on the retry ends the call on it": Uncaught in `window.__state()`: Error: getSnapshot failed, "Scenario: A page exception in the read of a step that failed after input ends the call on it, not inconclusive": Uncaught in `window.__state()`: Error: getSnapshot failed.',
      ],
      tests: [
        {
          name: 'Scenario: A page exception in the read of a step that failed before input ends the call on it',
          state: 'passed',
        },
        {
          name: 'Scenario: A page exception in the read of a step that failed on the retry ends the call on it',
          state: 'passed',
        },
        {
          name: 'Scenario: A page exception in the read of a step that failed after input ends the call on it, not inconclusive',
          state: 'passed',
        },
        {
          name: 'Scenario: Another error in the read of a failed step stays a diagnostic, and the call still retries',
          state: 'passed',
        },
      ],
    })
  }, 60_000)
})

describe('a test.fails `runOnDevice` test with the device setup file', () => {
  test('fails its file when its call ended inconclusive or with the device offline', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/failing-run-outcomes.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'In "Scenario: Backspace and Enter after foo" the driver ended inconclusive: the driver faulted after it sent input, so it was not retried. In "Scenario: Enter after foo" adb lost the device, so it was not retried: adb shell dumpsys input_method exited with 1: error: device offline. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {name: 'Scenario: Backspace and Enter after foo', state: 'passed'},
        {name: 'Scenario: Enter after foo', state: 'passed'},
      ],
    })
  }, 60_000)
})

describe('the job summary', () => {
  test("counts each test of the file by its result and its last driver call's outcome, with the undercount notes", async () => {
    const summaryFile = join(
      mkdtempSync(join(tmpdir(), 'thumbjar-summary-')),
      'summary.md',
    )
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    vi.stubEnv('THUMBJAR_FIXTURE_OUT_DIR', out)
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/every-outcome.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
          'src/fixtures/suites/summary-durations.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({
      result,
      summary: readFileSync(summaryFile, 'utf8'),
      verdict: JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')),
    }).toEqual({
      result: {
        file: 'failed',
        errors: [],
        tests: [
          {name: 'Scenario: Passed', state: 'passed'},
          {name: 'Scenario: Failed', state: 'failed'},
          {name: 'Scenario: Expected failure', state: 'passed'},
          {name: 'Scenario: Inconclusive after input', state: 'failed'},
          {name: 'Scenario: Device offline', state: 'failed'},
          {name: 'Scenario: Driver fault', state: 'failed'},
          {
            name: 'Scenario: Inconclusive while the device answered',
            state: 'failed',
          },
          {
            name: 'Scenario: Inconclusive while the device was not checked',
            state: 'failed',
          },
          {name: 'Scenario: Passed without a driver call', state: 'passed'},
          {
            name: 'Scenario: Passed on its last call after a driver fault',
            state: 'passed',
          },
          {name: 'Scenario: Passed in a group', state: 'passed'},
          {name: 'Scenario: Expected failure in a group', state: 'passed'},
          {name: 'Scenario: Passed in a group', state: 'failed'},
          {name: 'Scenario: Skipped', state: 'skipped'},
          {name: 'Scenario: Todo', state: 'skipped'},
          {
            name: 'Scenario: A case Gboard cannot drive',
            state: 'skipped',
            note: "Gboard cannot drive step 1 (compose): '💥' has no key on Gboard's letter page, which only maps a to z",
          },
        ],
      },
      summary: [
        '`src/fixtures/suites/every-outcome.ts`: 4 passed, 1 failed, 2 expected failure, 4 inconclusive, 1 device offline, 1 driver fault',
        '',
        '| # | Test | Outcome | Duration | Failure |',
        '| --- | --- | --- | --- | --- |',
        '| 1 | Scenario: Passed | passed | 23.4 s |  |',
        "| 2 | Scenario: Failed | failed | 23.4 s | expected 'foo\\\\n' to deeply equal 'foo' |",
        '| 3 | Scenario: Expected failure | expected failure | 23.4 s |  |',
        '| 4 | Scenario: Inconclusive after input | inconclusive | 23.4 s | read 3 of the page failed |',
        '| 5 | Scenario: Device offline | device offline | 23.4 s | adb shell dumpsys input_method exited with 1: error: device offline |',
        '| 6 | Scenario: Driver fault | driver fault | 23.4 s | read 1 of the page failed |',
        '| 7 | Scenario: Inconclusive while the device answered | inconclusive | 23.4 s | read 1 of the page failed |',
        '| 8 | Scenario: Inconclusive while the device was not checked | inconclusive | 23.4 s | read 1 of the page failed |',
        '| 9 | Scenario: Passed without a driver call | passed | 23.4 s |  |',
        '| 10 | Scenario: Passed on its last call after a driver fault | passed | 23.4 s |  |',
        '| 11 | A group > Scenario: Passed in a group | passed | 23.4 s |  |',
        '| 12 | A group > Scenario: Expected failure in a group | expected failure | 23.4 s |  |',
        '| 13 | Another group > Scenario: Passed in a group | inconclusive | 23.4 s | read 3 of the page failed |',
        '| 14 | A group that runs nothing > Scenario: Skipped | not run |  |  |',
        '| 15 | A group that runs nothing > Scenario: Todo | not run |  |  |',
        '| 16 | A group that runs nothing > Scenario: A case Gboard cannot drive | not run |  |  |',
        '',
        'Not counted as device offline: adb could still reach the device right after the failure. A device that dropped off and came back before that check is missed, so the device offline count can be too low.',
        '',
        'Could not check whether the device was reachable, so the device offline count can be too low.',
        '',
        'Taps sent and page events for "Scenario: Failed":\n  step 1: sent (none)\n          page (none)\n  step 2: sent Enter\n          page (none)',
        '',
        'Taps sent and page events for "Scenario: Inconclusive after input":\n  step 1: sent (none)\n          page (none)\n  step 2: sent Enter\n          page (none)',
        '',
        'Taps sent and page events for "Scenario: Passed in a group":\n  step 1: sent (none)\n          page (none)\n  step 2: sent Enter\n          page (none)',
        '',
        '',
      ].join('\n'),
      verdict: {
        version: 1,
        thumbjar: packageJson.version,
        counts: {
          'passed': 4,
          'failed': 1,
          'expected failure': 2,
          'inconclusive': 4,
          'device offline': 1,
          'driver fault': 1,
        },
        tests: [
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Passed',
            outcome: 'passed',
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: ['en-passed-keyboard.xml', 'en-passed.json'],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Failed',
            outcome: 'failed',
            reason: "expected 'foo\\n' to deeply equal 'foo'",
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: ['en-failed-keyboard.xml', 'en-failed.json'],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Expected failure',
            outcome: 'expected failure',
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: [
              'en-expected-failure-keyboard.xml',
              'en-expected-failure.json',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Inconclusive after input',
            outcome: 'inconclusive',
            reason:
              'the driver faulted after it sent input, so it was not retried',
            firstDivergingStep: {
              index: 1,
              type: 'enter',
              status: 'failed',
              reason: 'Error: read 3 of the page failed',
              keys: ['Enter'],
              events: [],
              textAfter: null,
            },
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: [
              'en-inconclusive-after-input-fail.xml',
              'en-inconclusive-after-input-keyboard.xml',
              'en-inconclusive-after-input.json',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Device offline',
            outcome: 'device offline',
            reason:
              'adb lost the device, so it was not retried: adb shell dumpsys input_method exited with 1: error: device offline',
            artifacts: ['en-device-offline-fail.xml'],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Driver fault',
            outcome: 'driver fault',
            reason: 'read 1 of the page failed',
            artifacts: [
              'en-driver-fault-fail.xml',
              'en-driver-fault-keyboard.xml',
              'en-driver-fault-retry-fail.xml',
              'en-driver-fault-retry-keyboard.xml',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Inconclusive while the device answered',
            outcome: 'inconclusive',
            // The restart, not the first attempt's read, ended the call inconclusive.
            reason:
              'the restart before the retry did not show a fresh Chrome: adb timed out during the Chrome restart: adb shell pidof com.android.chrome ran past 5s before the restart, old pid unread, new pid unread',
            artifacts: [
              'en-inconclusive-while-the-device-answered-fail.xml',
              'en-inconclusive-while-the-device-answered-keyboard.xml',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Inconclusive while the device was not checked',
            outcome: 'inconclusive',
            // The restart, not the first attempt's read, ended the call inconclusive.
            reason:
              'the restart before the retry did not show a fresh Chrome: adb timed out during the Chrome restart: adb shell pidof com.android.chrome ran past 5s before the restart, old pid unread, new pid unread',
            artifacts: [
              'en-inconclusive-while-the-device-was-not-checked-fail.xml',
              'en-inconclusive-while-the-device-was-not-checked-keyboard.xml',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Passed without a driver call',
            outcome: 'passed',
            artifacts: [],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Passed on its last call after a driver fault',
            outcome: 'passed',
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: [
              'en-passed-on-its-last-call-after-a-driver-fault-fail.xml',
              'en-passed-on-its-last-call-after-a-driver-fault-keyboard.xml',
              'en-passed-on-its-last-call-after-a-driver-fault-retry-fail.xml',
              'en-passed-on-its-last-call-after-a-driver-fault-retry-keyboard.xml',
              'en-passed-on-its-last-call-after-a-driver-fault.json',
            ],
          },
          // The two tests named "Scenario: Passed in a group" share their artifacts' names, and each lists
          // only the files its own call wrote.
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'A group > Scenario: Passed in a group',
            outcome: 'passed',
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: [
              'en-passed-in-a-group-keyboard.xml',
              'en-passed-in-a-group.json',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'A group > Scenario: Expected failure in a group',
            outcome: 'expected failure',
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: [
              'en-expected-failure-in-a-group-keyboard.xml',
              'en-expected-failure-in-a-group.json',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Another group > Scenario: Passed in a group',
            outcome: 'inconclusive',
            reason:
              'the driver faulted after it sent input, so it was not retried',
            firstDivergingStep: {
              index: 1,
              type: 'enter',
              status: 'failed',
              reason: 'Error: read 3 of the page failed',
              keys: ['Enter'],
              events: [],
              textAfter: null,
            },
            taps: [
              {keys: 0, events: 0},
              {keys: 1, events: 0},
            ],
            artifacts: [
              'en-passed-in-a-group-fail.xml',
              'en-passed-in-a-group-keyboard.xml',
              'en-passed-in-a-group.json',
            ],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'A group that runs nothing > Scenario: Skipped',
            artifacts: [],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'A group that runs nothing > Scenario: Todo',
            artifacts: [],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'A group that runs nothing > Scenario: A case Gboard cannot drive',
            artifacts: [],
          },
        ],
      },
    })
  }, 60_000)

  test('writes the summary to GITHUB_STEP_SUMMARY', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'thumbjar-summary-'))
    const stepSummary = join(directory, 'step-summary.md')
    writeFileSync(stepSummary, '')
    vi.stubEnv('GITHUB_STEP_SUMMARY', stepSummary)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/nested-outcomes.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
          'src/fixtures/suites/summary-durations.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({
      result,
      stepSummary: readFileSync(stepSummary, 'utf8'),
    }).toEqual({
      result: {
        file: 'passed',
        errors: [],
        tests: [
          {name: 'Scenario: Passed', state: 'passed'},
          {name: 'Scenario: Expected failure', state: 'passed'},
          {name: 'Scenario: Skipped', state: 'skipped'},
          {name: 'Scenario: Todo', state: 'skipped'},
          {
            name: 'Scenario: Skipped as it runs',
            state: 'skipped',
            note: 'unsupported',
          },
          {name: 'Scenario: Passed on its retry', state: 'passed'},
          {name: 'Scenario: Same name', state: 'passed'},
          {name: 'Scenario: Same name', state: 'passed'},
        ],
      },
      stepSummary: [
        '`src/fixtures/suites/nested-outcomes.ts`: 3 passed, 0 failed, 1 expected failure, 1 inconclusive, 0 device offline, 0 driver fault',
        '',
        '| # | Test | Outcome | Duration | Failure |',
        '| --- | --- | --- | --- | --- |',
        '| 1 | outer > inner > Scenario: Passed | passed | 23.4 s |  |',
        '| 2 | outer > inner > Scenario: Expected failure | expected failure | 23.4 s |  |',
        '| 3 | outer > inner > Scenario: Skipped | not run |  |  |',
        '| 4 | outer > inner > Scenario: Todo | not run |  |  |',
        '| 5 | outer > inner > Scenario: Skipped as it runs | not run |  |  |',
        '| 6 | Scenario: Passed on its retry | passed | 23.4 s |  |',
        '| 7 | first > Scenario: Same name | inconclusive | 23.4 s | the driver faulted after it sent input, so it was not retried |',
        '| 8 | second > Scenario: Same name | passed | 23.4 s |  |',
        '',
        '',
      ].join('\n'),
    })
  }, 60_000)

  // A write to no destination would throw in the setup file and fail the file.
  test('is not written without GITHUB_STEP_SUMMARY', async () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/nested-outcomes.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({file: result.file, errors: result.errors}).toEqual({
      file: 'passed',
      errors: [],
    })
  }, 60_000)
})

describe('the taps a failed test prints', () => {
  test('are printed at the end of the file for each test that ends failed, and for no other', async () => {
    const captured = join(
      mkdtempSync(join(tmpdir(), 'thumbjar-stderr-')),
      'stderr.txt',
    )
    writeFileSync(captured, '')
    vi.stubEnv('THUMBJAR_CAPTURED_STDERR', captured)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/taps-print-on-final-state.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/fixtures/suites/capture-stderr.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({result, stderr: readFileSync(captured, 'utf8')}).toEqual({
      result: {
        file: 'failed',
        errors: [],
        tests: [
          {name: 'Scenario: Ordinary failure', state: 'failed'},
          {name: 'Scenario: Expected failure', state: 'passed'},
          {name: 'Scenario: Unexpected pass', state: 'failed'},
        ],
      },
      stderr: [
        'Taps sent and page events for "Scenario: Ordinary failure":\n  step 1: sent (none)\n          page (none)\n  step 2: sent Enter\n          page (none)',
        'Taps sent and page events for "Scenario: Unexpected pass":\n  step 1: sent (none)\n          page (none)\n  step 2: sent Enter\n          page (none)',
        '',
      ].join('\n'),
    })
  }, 60_000)
})

test('an English run switches Gboard off the Japanese layout an earlier run left', async () => {
  expect(
    await runSuite({
      root,
      file: 'src/fixtures/suites/english-after-japanese.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      provide: EN_CONTEXT,
    }),
  ).toEqual({
    file: 'passed',
    errors: [],
    tests: [
      {
        name: 'Scenario: An English run types on the English layout when Gboard opens on Japanese from an earlier run',
        state: 'passed',
      },
    ],
  })
}, 30_000)

test('classified mistaps under runOnDevice', async () => {
  expect(
    await runSuite({
      root,
      file: 'src/fixtures/suites/run-mistaps.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      provide: EN_CONTEXT,
    }),
  ).toEqual({
    file: 'passed',
    errors: [],
    tests: [
      {name: 'Scenario: en retries a symbol popup', state: 'passed'},
      {
        name: 'Scenario: ja retries a symbol popup',
        state: 'skipped',
        note: 'needs ja',
      },
      {
        name: 'Scenario: en retries a Space-committed Dash mistap',
        state: 'passed',
      },
      {
        name: 'Scenario: en retries a Dash mistap in a step whose capital took a Shift tap, which types nothing',
        state: 'passed',
      },
      {
        name: 'Scenario: a Space tap with non-space insertText cannot classify a symbol',
        state: 'passed',
      },
      {name: 'Scenario: retries a digit', state: 'passed'},
      {name: 'Scenario: repeated _ is inconclusive', state: 'passed'},
      {name: 'Scenario: repeated 7 is inconclusive', state: 'passed'},
      {
        name: 'Scenario: an editor that rewrites - as _ keeps its text',
        state: 'passed',
      },
      {
        name: 'Scenario: an editor that rewrites - as ~ keeps its text',
        state: 'passed',
      },
      {
        name: 'Scenario: an unrecorded ~ keeps the editor text',
        state: 'passed',
      },
      {
        name: 'Scenario: missing beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: extra beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: reordered beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: unmatched following tap beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: multiple characters beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: a page exception takes precedence over a symbol mistap',
        state: 'passed',
      },
      {
        name: 'Scenario: a timeout after mistap classification keeps its reason',
        state: 'passed',
      },
      {
        name: 'Scenario: a timeout during a mistap restart keeps its reason',
        state: 'passed',
      },
      {
        name: 'Scenario: a Dash mistap restart with an offline force-stop ends device offline',
        state: 'passed',
      },
      {
        name: 'Scenario: a Dash mistap restart whose old Chrome never stops ends inconclusive',
        state: 'passed',
      },
      {
        name: 'Scenario: a digit a load step put in the field counts as an editor result',
        state: 'passed',
      },
      {
        name: 'Scenario: a digit the page created on load counts as an editor result',
        state: 'passed',
      },
      {
        name: 'Scenario: a digit a long press typed after page-created digits is a mistap',
        state: 'passed',
      },
    ],
  })
}, 30_000)

test('classified mistaps under runOnDevice with ja keyboard', async () => {
  expect(
    await runSuite({
      root,
      file: 'src/fixtures/suites/run-mistaps.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      provide: JA_CONTEXT,
    }),
  ).toEqual({
    file: 'passed',
    errors: [],
    tests: [
      {
        name: 'Scenario: en retries a symbol popup',
        state: 'skipped',
        note: 'needs en',
      },
      {name: 'Scenario: ja retries a symbol popup', state: 'passed'},
      {
        name: 'Scenario: en retries a Space-committed Dash mistap',
        state: 'passed',
      },
      {
        name: 'Scenario: en retries a Dash mistap in a step whose capital took a Shift tap, which types nothing',
        state: 'skipped',
        note: 'needs en',
      },
      {
        name: 'Scenario: a Space tap with non-space insertText cannot classify a symbol',
        state: 'passed',
      },
      {name: 'Scenario: retries a digit', state: 'passed'},
      {name: 'Scenario: repeated _ is inconclusive', state: 'passed'},
      {name: 'Scenario: repeated 7 is inconclusive', state: 'passed'},
      {
        name: 'Scenario: an editor that rewrites - as _ keeps its text',
        state: 'passed',
      },
      {
        name: 'Scenario: an editor that rewrites - as ~ keeps its text',
        state: 'passed',
      },
      {
        name: 'Scenario: an unrecorded ~ keeps the editor text',
        state: 'passed',
      },
      {
        name: 'Scenario: missing beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: extra beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: reordered beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: unmatched following tap beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: multiple characters beforeinputs cannot classify a symbol',
        state: 'passed',
      },
      {
        name: 'Scenario: a page exception takes precedence over a symbol mistap',
        state: 'passed',
      },
      {
        name: 'Scenario: a timeout after mistap classification keeps its reason',
        state: 'passed',
      },
      {
        name: 'Scenario: a timeout during a mistap restart keeps its reason',
        state: 'passed',
      },
      {
        name: 'Scenario: a Dash mistap restart with an offline force-stop ends device offline',
        state: 'passed',
      },
      {
        name: 'Scenario: a Dash mistap restart whose old Chrome never stops ends inconclusive',
        state: 'passed',
      },
      {
        name: 'Scenario: a digit a load step put in the field counts as an editor result',
        state: 'passed',
      },
      {
        name: 'Scenario: a digit the page created on load counts as an editor result',
        state: 'passed',
      },
      {
        name: 'Scenario: a digit a long press typed after page-created digits is a mistap',
        state: 'passed',
      },
    ],
  })
}, 30_000)

test('test.fails cannot hide repeated mistaps', async () => {
  const result = await runSuite({
    root,
    file: 'src/fixtures/suites/run-mistap-fails.ts',
    setupFiles: ['src/fixtures/suites/gboard-device.ts', 'src/vitest/setup.ts'],
    testTimeout: 15_000,
    provide: EN_CONTEXT,
  })
  expect(result.file).toEqual('failed')
  expect(result.tests).toEqual([
    {
      name: 'Scenario: inconclusive _ cannot be an expected failure',
      state: 'passed',
    },
    {
      name: 'Scenario: inconclusive 7 cannot be an expected failure',
      state: 'passed',
    },
  ])
  expect(result.errors).toEqual([
    "In \"Scenario: inconclusive _ cannot be an expected failure\" the driver ended inconclusive: mistap: key 'Dash' typed '_' instead of '-'. In \"Scenario: inconclusive 7 cannot be an expected failure\" the driver ended inconclusive: mistap: digit 7 in typed text '7' that neither the starting text nor the letters hold. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.",
  ])
}, 30_000)

describe('the page override of a `runOnDevice` call', () => {
  test('resolves a sibling, a subdirectory and the default, keeps a query, rejects any page outside the page directory, and fails a missing page before device activity', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/page-override.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: Default page uses the project page',
          state: 'passed',
        },
        {
          name: 'Scenario: Sibling page resolves to the same directory',
          state: 'passed',
        },
        {
          name: 'Scenario: Subdirectory page resolves under the served directory',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "../outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "%2e%2e/outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page ".%2e/outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "%2E./outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "..\\\\outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "%2e%2e%2foutside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "sub/../../outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "..?x" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "..#x" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "/abs.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page " /abs.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "\\\\abs.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "//evil.com/page.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "http://evil.com/page.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "http://probe.invalid/dir/outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "//probe.invalid/dir/outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "http://localhost:8765/outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page " http://localhost:8765/outside.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "C:\\\\page.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: Page "%E0%A4%A.html" outside the page directory is rejected before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: A query or fragment is kept and not read as a path',
          state: 'passed',
        },
        {
          name: 'Scenario: A page whose file name has a # or % is given encoded, as the project page is',
          state: 'passed',
        },
        {
          name: 'Scenario: Missing page fails before device activity',
          state: 'passed',
        },
        {
          name: 'Scenario: An unsupported step with a missing page is skipped without fetching',
          state: 'skipped',
          note: "Gboard cannot drive step 1 (compose): '💥' has no key on Gboard's letter page, which only maps a to z",
        },
      ],
    })
  }, 60_000)
})

test('page actions share whole-case retry and input boundaries', async () => {
  expect(
    await runSuite({
      root,
      file: 'src/fixtures/suites/page-actions.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      provide: EN_CONTEXT,
    }),
  ).toEqual({
    file: 'passed',
    errors: [],
    tests: [
      {
        name: 'Scenario: A page transport fault before input replays the whole case',
        state: 'passed',
      },
      {
        name: 'Scenario: A page transport fault in step five after input in step two is inconclusive',
        state: 'passed',
      },
      {
        name: 'Scenario: A page-owned load runs after the field has focus and the typing starts at the next step',
        state: 'passed',
      },
      {
        name: 'Scenario: A page case may contain digits absent from keyboard inputs',
        state: 'passed',
      },
    ],
  })
})

test('artifact names are prefixed with the keyboard and slugified test name', () => {
  expect(slug('Scenario: Two calls')).toEqual('two-calls')
  expect(slug('Scenario: Pressing Enter while kyou is composing')).toEqual(
    'pressing-enter-while-kyou-is-composing',
  )
})

describe('verdict.json', () => {
  test("lists the files every call of a test wrote in this run, and quotes the driver's reason for an outcome the driver decided", async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    // An earlier run's files, which no call of this run writes. The second test's files also start with
    // the first test's artifact name, and are not the first test's either.
    writeFileSync(join(out, 'en-two-calls-fail.xml'), '')
    vi.stubEnv('THUMBJAR_FIXTURE_OUT_DIR', out)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/verdict-calls.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        provide: EN_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({
      result,
      tests: JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')).tests,
    }).toEqual({
      result: {
        file: 'failed',
        errors: [],
        tests: [
          {name: 'Scenario: Two calls', state: 'passed'},
          {name: 'Scenario: Two calls retry', state: 'failed'},
          {name: 'Scenario: Caught driver fault', state: 'failed'},
        ],
      },
      tests: [
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/verdict-calls.ts',
          name: 'Scenario: Two calls',
          outcome: 'passed',
          taps: [
            {keys: 0, events: 0},
            {keys: 1, events: 0},
          ],
          artifacts: ['en-two-calls-keyboard.xml', 'en-two-calls.json'],
        },
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/verdict-calls.ts',
          name: 'Scenario: Two calls retry',
          outcome: 'device offline',
          // The restart before the retry lost the device, not the first attempt's mistap.
          reason:
            'adb lost the device, so it was not retried: adb shell am force-stop com.android.chrome exited with 1: error: device offline',
          taps: [{keys: 1, events: 1}],
          artifacts: [
            'en-two-calls-retry-fail.xml',
            'en-two-calls-retry-keyboard.xml',
            'en-two-calls-retry.json',
          ],
        },
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/verdict-calls.ts',
          name: 'Scenario: Caught driver fault',
          outcome: 'driver fault',
          // The fault the call threw, not the assertion the test failed on after it caught it.
          reason: 'read 1 of the page failed',
          artifacts: [
            'en-caught-driver-fault-fail.xml',
            'en-caught-driver-fault-keyboard.xml',
            'en-caught-driver-fault-retry-fail.xml',
            'en-caught-driver-fault-retry-keyboard.xml',
          ],
        },
      ],
    })
  }, 60_000)

  test('lists the files every call of a test wrote under the ja keyboard', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    vi.stubEnv('THUMBJAR_FIXTURE_OUT_DIR', out)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/verdict-calls.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        provide: JA_CONTEXT,
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({
      result,
      tests: JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')).tests,
    }).toEqual({
      result: {
        file: 'failed',
        errors: [],
        tests: [
          {name: 'Scenario: Two calls', state: 'passed'},
          {name: 'Scenario: Two calls retry', state: 'failed'},
          {name: 'Scenario: Caught driver fault', state: 'failed'},
        ],
      },
      tests: [
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/verdict-calls.ts',
          name: 'Scenario: Two calls',
          outcome: 'passed',
          taps: [
            {keys: 0, events: 0},
            {keys: 1, events: 0},
          ],
          artifacts: ['ja-two-calls-keyboard.xml', 'ja-two-calls.json'],
        },
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/verdict-calls.ts',
          name: 'Scenario: Two calls retry',
          outcome: 'device offline',
          reason:
            'adb lost the device, so it was not retried: adb shell am force-stop com.android.chrome exited with 1: error: device offline',
          taps: [{keys: 1, events: 1}],
          artifacts: [
            'ja-two-calls-retry-fail.xml',
            'ja-two-calls-retry-keyboard.xml',
            'ja-two-calls-retry.json',
          ],
        },
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/verdict-calls.ts',
          name: 'Scenario: Caught driver fault',
          outcome: 'driver fault',
          reason: 'read 1 of the page failed',
          artifacts: [
            'ja-caught-driver-fault-fail.xml',
            'ja-caught-driver-fault-keyboard.xml',
            'ja-caught-driver-fault-retry-fail.xml',
            'ja-caught-driver-fault-retry-keyboard.xml',
          ],
        },
      ],
    })
  }, 60_000)
})
