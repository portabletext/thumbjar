import {spawn} from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {isAbsolute, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, type TestContext, test, vi} from 'vitest'
import {startVitest} from 'vitest/node'
import packageJson from '../package.json' with {type: 'json'}
import {claimArtifactName, slug} from './driver.ts'
import {
  fixtureJapaneseKeyMap,
  fixtureKeyMap,
} from './fixtures/suites/key-map-fixture.ts'
import {FIELD_BOUNDARY} from './gboard/typing.ts'
import {writeKeyMap, type KeyMap} from './key-map.ts'
import {readCalls, readTests} from './records.ts'
import {runSteps} from './run-steps.test-support.ts'
import {writeReport} from './run/report.ts'
import {
  runSuite as runSuiteIn,
  writeSuiteSession,
  type SuiteSession,
} from './suite.test-support.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const EVERY_OUTCOME = 'src/fixtures/suites/every-outcome.ts'

const EN_CONTEXT = {device: 'android', keyboard: 'en-US'} as const
const JA_CONTEXT = {device: 'android', keyboard: 'ja-JP'} as const

/**
 * Run a fixture suite on a device `thumbjar run` prepared, with a new out directory unless the test names
 * its own to read the artifacts, and the key map the preparation walked where the test gives one.
 */
function runSuite(
  options: Omit<Parameters<typeof runSuiteIn>[0], 'session'> & {
    /** The device the suite types on, `en-US` Gboard on Android unless given. */
    session?: SuiteSession & {keys?: KeyMap}
  },
): ReturnType<typeof runSuiteIn> {
  const {keys, ...session}: SuiteSession & {keys?: KeyMap} =
    options.session ?? EN_CONTEXT
  const out = session.out ?? mkdtempSync(join(tmpdir(), 'thumbjar-device-'))
  const file = writeSuiteSession({...EN_CONTEXT, ...session, out})
  if (keys !== undefined) {
    writeKeyMap(join(out, 'thumbjar-keys.json'), keys)
  }
  return runSuiteIn({...options, session: file})
}

/** Vitest's error for a test that ran past its timeout of `ms`. */
function testTimedOut(ms: number): string {
  return `Test timed out in ${ms}ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".`
}

/**
 * Report what the suite left in `<out>`, as `thumbjar run` does once its command has exited: the verdict
 * and the job summary from `calls.jsonl` and `tests.jsonl`. `status` is the command's own.
 */
function report(out: string, status = 0): string | undefined {
  return writeReport({out, status})
}

/** The tests of the `<out>/verdict.json` a report wrote. */
function reportedTests(out: string): unknown {
  report(out)
  return (
    JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')) as {
      tests: unknown[]
    }
  ).tests
}

/** Each test's name, outcome and reason in the `<out>/verdict.json` a report wrote. */
function verdictOutcomes(out: string): unknown {
  report(out)
  return (
    JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')) as {
      tests: Array<{name: string; outcome?: string; reason?: string}>
    }
  ).tests.map(({name, outcome, reason}) => ({name, outcome, reason}))
}

describe(runSteps.name, () => {
  test.each([
    'split',
    'gone',
    'page',
    'normal',
    'caught',
    'caught skip',
    'undeclared',
    'core',
    'expected split',
    'expected gone',
    'expected page',
    'mix page',
    'mix gone',
    'twice',
    'caught misuse',
    'skip',
    'outside',
    'retry',
    'repeats',
    'later',
    'unawaited',
    'completed',
    'late exception',
  ])(
    'expectFailure: %s',
    async (compositionCase) => {
      const out = mkdtempSync(join(tmpdir(), 'thumbjar-split-'))
      const core = compositionCase === 'core'
      const result = await runSuite({
        root,
        file: 'src/fixtures/suites/composition-split.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          ...(core ? [] : ['src/vitest/setup.ts']),
        ],
        provide: {compositionCase},
        session: {...JA_CONTEXT, out, keys: fixtureJapaneseKeyMap},
      })
      const matched = ['split', 'gone', 'page'].includes(compositionCase)
      expect(result.file, result.errors.join(' ')).toBe(
        matched || core || compositionCase === 'skip' ? 'passed' : 'failed',
      )
      const expectation = readTests(out)?.[0]?.expectation
      const calls = readCalls(out)
      if (
        [
          'split',
          'normal',
          'caught',
          'caught skip',
          'undeclared',
          'core',
        ].includes(compositionCase)
      ) {
        expect(
          calls.map(({state, outcome, reason}) => ({state, outcome, reason})),
        ).toEqual([
          {
            state: 'composition-split',
            outcome: 'failed',
            reason: expect.stringMatching(/step 3.*今日.*きょ.*う/),
          },
        ])
        expect(verdictOutcomes(out)).toEqual([
          {
            name: compositionCase,
            outcome: matched ? 'expected failure' : 'failed',
            reason: calls[0]!.reason,
          },
        ])
        expect(report(out)).toContain(calls[0]!.reason)
        if (!matched) {
          return
        }
      }
      if (matched) {
        expect(expectation).toEqual({
          decision: 'matched',
          callId: calls[0]!.id,
          kind: calls[0]!.state,
          ...(compositionCase === 'page'
            ? {pattern: {source: 'BOOM', flags: 'i'}}
            : {}),
        })
      } else {
        expect(expectation?.decision).toBe(
          compositionCase === 'skip'
            ? 'not run'
            : compositionCase === 'completed'
              ? 'missing'
              : 'rejected',
        )
        if (compositionCase === 'late exception') {
          expect(calls.map((call) => call.state)).toEqual(['page-exception'])
        }
        if (
          ['mix page', 'mix gone', 'twice', 'caught misuse'].includes(
            compositionCase,
          )
        ) {
          expect(expectation?.diagnostic).toContain('a test declares one')
        }
      }
    },
    30000,
  )

  test('iOS cannot leave the reading open for a split declaration', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-ios-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/ios-conversion-row-gone.ts',
      setupFiles: [
        'src/fixtures/suites/ios-simulator.ts',
        'src/vitest/setup.ts',
      ],
      provide: {compositionCase: 'split'},
      session: {device: 'ios', keyboard: 'ja-JP', out},
    })
    expect(result.file).toBe('passed')
    expect(readTests(out)?.[0]?.expectation).toEqual({
      kind: 'composition-split',
      decision: 'not run',
    })
    expect(readCalls(out).map((call) => call.outcome)).toEqual(['unsupported'])
  })
  test.each([
    'declared',
    'undeclared',
    'normal',
    'caught',
    'outside test.fails',
    'not last',
    'skipped',
    'skip after completion',
    'completed',
    'page exception',
    'fault',
    'both',
    'retry',
    'repeats',
  ])(
    'composition expectation: %s',
    async (compositionCase) => {
      const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
      const result = await runSuite({
        root,
        file: 'src/fixtures/suites/conversion-row-gone.ts',
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
        ],
        provide: {compositionCase},
        session: {...JA_CONTEXT, out, keys: fixtureJapaneseKeyMap},
      })
      const expectation = readTests(out)?.[0]?.expectation
      if (compositionCase === 'skipped') {
        expect({file: result.file, expectation}).toEqual({
          file: 'passed',
          expectation: {kind: 'conversion-row-gone', decision: 'not run'},
        })
        return
      }
      expect(result.file).toBe(
        compositionCase === 'declared' ? 'passed' : 'failed',
      )
      if (
        compositionCase === 'declared' ||
        compositionCase === 'undeclared' ||
        compositionCase === 'normal' ||
        compositionCase === 'caught'
      ) {
        const calls = readCalls(out)
        expect(
          calls.map(({state, outcome, reason}) => ({state, outcome, reason})),
        ).toEqual([
          {
            state: 'conversion-row-gone',
            outcome: 'failed',
            reason: expect.stringMatching(/step 3.*今日.*きょう/),
          },
        ])
        expect(verdictOutcomes(out)).toEqual([
          {
            name: compositionCase,
            outcome:
              compositionCase === 'declared' ? 'expected failure' : 'failed',
            reason: expect.stringContaining('今日'),
          },
        ])
        if (compositionCase !== 'declared') {
          expect(result.errors.join(' ')).toContain('conversion row')
        } else {
          expect(report(out)).toContain(`| ${calls[0]!.reason} |`)
          expect(expectation).toEqual({
            callId: calls[0]!.id,
            kind: 'conversion-row-gone',
            decision: 'matched',
          })
        }
      } else {
        expect(expectation?.decision).toBe(
          compositionCase === 'completed' ||
            compositionCase === 'skip after completion'
            ? 'missing'
            : 'rejected',
        )
        if (compositionCase === 'both') {
          expect(expectation?.diagnostic).toContain('a test declares one')
        }
        if (compositionCase === 'not last') {
          expect(expectation?.diagnostic).toContain(
            'Another call was made after it',
          )
        }
        if (
          compositionCase === 'page exception' ||
          compositionCase === 'fault'
        ) {
          expect(readCalls(out).map((call) => call.state)).toEqual([
            compositionCase === 'fault' ? 'faulted' : 'page-exception',
          ])
        }
        if (compositionCase === 'retry' || compositionCase === 'repeats') {
          expect(expectation?.diagnostic).toContain('retry or repeats')
        }
      }
    },
    30_000,
  )

  test('an iOS missing candidate stays inconclusive under a composition expectation', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/ios-conversion-row-gone.ts',
      setupFiles: [
        'src/fixtures/suites/ios-simulator.ts',
        'src/vitest/setup.ts',
      ],
      session: {device: 'ios', keyboard: 'ja-JP', out},
    })
    expect({
      file: result.file,
      decision: readTests(out)?.[0]?.expectation?.decision,
      calls: readCalls(out).map(({state, outcome, fault}) => ({
        state,
        outcome,
        fault,
      })),
    }).toEqual({
      file: 'failed',
      decision: 'rejected',
      calls: [
        {
          state: 'inconclusive',
          outcome: 'driver fault',
          fault: expect.stringContaining('did not offer the candidate'),
        },
      ],
    })
  }, 30_000)

  test('stops a hung failure dump before the retry starts', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/retried-typing.ts',
        setupFiles: ['src/fixtures/suites/dump-hangs.ts'],
        testTimeout: 15_000,
        session: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A call with its steps in place of the context throws before the device',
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
        session: JA_CONTEXT,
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
        session: JA_CONTEXT,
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
        session: EN_CONTEXT,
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

  test('passes the file of a test that expects the exception with `expectPageException`, and reports an expected failure', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/page-throws-expected.ts',
      setupFiles: [
        'src/fixtures/suites/page-throws-once.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out},
    })
    // A fresh read of the records, as `thumbjar run` makes once the command has exited.
    const summary = report(out)
    const exception = `Uncaught in \`${FIELD_BOUNDARY.slice(0, 60)}\`: Error: getSnapshot failed`
    const calls = readCalls(out)

    expect({
      result,
      calls: calls.map(({outcome, state, pageException, artifacts}) => ({
        outcome,
        state,
        pageException,
        // One attempt: the driver never retries a page exception.
        attempts: [...new Set(artifacts.map((file) => file.split('/').at(-2)))],
      })),
      tests: readTests(out)?.map(({state, fails, expectation}) => ({
        state,
        fails,
        expectation,
      })),
      verdict: (
        JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')) as {
          counts: unknown
          tests: Array<{outcome?: string; reason?: string}>
        }
      ).tests.map(({outcome, reason}) => ({outcome, reason})),
      summary: summary
        ?.split('\n')
        .filter((line) => line.startsWith('`') || line.startsWith('| 1 '))
        // The duration, which varies.
        .map((line) => line.replace(/ \| [\d.]+ s \| /, ' | ')),
    }).toEqual({
      result: {
        file: 'passed',
        errors: [],
        tests: [
          {
            name: 'Scenario: The editor throws the exception the test expects',
            state: 'passed',
          },
        ],
      },
      calls: [
        {
          outcome: 'failed',
          state: 'page-exception',
          pageException: exception,
          attempts: ['1'],
        },
      ],
      tests: [
        {
          state: 'passed',
          fails: true,
          expectation: {
            kind: 'page-exception',
            pattern: {source: 'getSnapshot failed', flags: ''},
            callId: calls[0]?.id,
            decision: 'matched',
          },
        },
      ],
      verdict: [{outcome: 'expected failure', reason: exception}],
      summary: [
        '`src/fixtures/suites/page-throws-expected.ts`: 0 passed, 0 failed, 1 expected failure, 0 inconclusive, 0 device offline, 0 driver fault',
        `| 1 | Scenario: The editor throws the exception the test expects | expected failure | ${exception.replaceAll('`', "'")} |`,
      ],
    })
  }, 30_000)
})

describe('a page exception a test declares with `expectPageException`', () => {
  test('accepts only the matching exception on the declared call that ends the test, and fails the file and the report on every other ending', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/expected-page-exceptions.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    const snapshot =
      'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed'
    const thrown = (message: string) =>
      `Uncaught in \`window.__thumbjar.action("load")\`: ${message}`
    const expected = (name: string) =>
      `"${name}" expected a page exception matching /getSnapshot failed/.`
    const calls = readCalls(out)
    const decisions = readTests(out)?.map(({name, expectation}) => [
      name,
      expectation?.decision,
      expectation?.callId === undefined
        ? undefined
        : calls.find((call) => call.id === expectation.callId)?.state,
      expectation?.diagnostic,
    ])

    expect({result, decisions, verdict: verdictOutcomes(out)}).toEqual({
      result: {
        file: 'failed',
        errors: [
          [
            `${expected('Scenario: The page throws another exception')} The page threw ${thrown('Error: boom')}.`,
            `${expected('Scenario: A healthy call, then an unrelated assertion')} The call completed without a page exception.`,
            `${expected('Scenario: A caught exception on another call, then a healthy declared call')} The call completed without a page exception.`,
            `${expected('Scenario: The declared exception, caught, then another call')} Another call was made after it; the expected call ends the test.`,
            `${expected('Scenario: A declared chain that never runs, and a second declaration')} \`expectPageException\` was called 2 times; a test declares one.`,
            `${expected('Scenario: A declaration outside test.fails, caught')} \`expectPageException\` only goes in a \`test.fails\` test.`,
          ].join(' '),
        ],
        tests: [
          {
            name: 'Scenario: A healthy call, then the declared one, whose exception the read after a failed tap finds',
            state: 'passed',
          },
          {
            name: 'Scenario: The page throws another exception',
            state: 'passed',
          },
          {
            name: 'Scenario: A healthy call, then an unrelated assertion',
            state: 'passed',
          },
          // `test.fails` reports the healthy body as an unexpected pass.
          {
            name: 'Scenario: A healthy call the test passes on',
            state: 'failed',
          },
          {
            name: 'Scenario: A caught exception on another call, then a healthy declared call',
            state: 'passed',
          },
          {
            name: 'Scenario: The declared exception, caught, then another call',
            state: 'passed',
          },
          {
            name: 'Scenario: A declared chain that never runs, and a second declaration',
            state: 'passed',
          },
          {
            name: 'Scenario: A declaration outside test.fails, caught',
            state: 'passed',
          },
          {
            name: 'Scenario: A declared case the keyboard cannot drive',
            state: 'skipped',
            note: "Gboard cannot drive step 1 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
          },
        ],
      },
      decisions: [
        [
          'Scenario: A healthy call, then the declared one, whose exception the read after a failed tap finds',
          'matched',
          'page-exception',
          undefined,
        ],
        [
          'Scenario: The page throws another exception',
          'rejected',
          'page-exception',
          `${expected('Scenario: The page throws another exception')} The page threw ${thrown('Error: boom')}.`,
        ],
        [
          'Scenario: A healthy call, then an unrelated assertion',
          'missing',
          'complete',
          `${expected('Scenario: A healthy call, then an unrelated assertion')} The call completed without a page exception.`,
        ],
        [
          'Scenario: A healthy call the test passes on',
          'missing',
          'complete',
          `${expected('Scenario: A healthy call the test passes on')} The call completed without a page exception.`,
        ],
        [
          'Scenario: A caught exception on another call, then a healthy declared call',
          'missing',
          'complete',
          `${expected('Scenario: A caught exception on another call, then a healthy declared call')} The call completed without a page exception.`,
        ],
        [
          'Scenario: The declared exception, caught, then another call',
          'rejected',
          'page-exception',
          `${expected('Scenario: The declared exception, caught, then another call')} Another call was made after it; the expected call ends the test.`,
        ],
        [
          'Scenario: A declared chain that never runs, and a second declaration',
          'rejected',
          undefined,
          `${expected('Scenario: A declared chain that never runs, and a second declaration')} \`expectPageException\` was called 2 times; a test declares one.`,
        ],
        [
          'Scenario: A declaration outside test.fails, caught',
          'rejected',
          undefined,
          `${expected('Scenario: A declaration outside test.fails, caught')} \`expectPageException\` only goes in a \`test.fails\` test.`,
        ],
        [
          'Scenario: A declared case the keyboard cannot drive',
          'not run',
          undefined,
          undefined,
        ],
      ],
      verdict: [
        {
          name: 'Scenario: A healthy call, then the declared one, whose exception the read after a failed tap finds',
          outcome: 'expected failure',
          reason: snapshot,
        },
        {
          name: 'Scenario: The page throws another exception',
          outcome: 'failed',
          reason: `${expected('Scenario: The page throws another exception')} The page threw ${thrown('Error: boom')}.`,
        },
        {
          name: 'Scenario: A healthy call, then an unrelated assertion',
          outcome: 'failed',
          reason: `${expected('Scenario: A healthy call, then an unrelated assertion')} The call completed without a page exception.`,
        },
        {
          name: 'Scenario: A healthy call the test passes on',
          outcome: 'failed',
          reason: `${expected('Scenario: A healthy call the test passes on')} The call completed without a page exception.`,
        },
        {
          name: 'Scenario: A caught exception on another call, then a healthy declared call',
          outcome: 'failed',
          reason: `${expected('Scenario: A caught exception on another call, then a healthy declared call')} The call completed without a page exception.`,
        },
        {
          name: 'Scenario: The declared exception, caught, then another call',
          outcome: 'failed',
          reason: `${expected('Scenario: The declared exception, caught, then another call')} Another call was made after it; the expected call ends the test.`,
        },
        {
          name: 'Scenario: A declared chain that never runs, and a second declaration',
          outcome: 'failed',
          reason: `${expected('Scenario: A declared chain that never runs, and a second declaration')} \`expectPageException\` was called 2 times; a test declares one.`,
        },
        {
          name: 'Scenario: A declaration outside test.fails, caught',
          outcome: 'failed',
          reason: `${expected('Scenario: A declaration outside test.fails, caught')} \`expectPageException\` only goes in a \`test.fails\` test.`,
        },
        {
          name: 'Scenario: A declared case the keyboard cannot drive',
          outcome: undefined,
          reason: undefined,
        },
      ],
    })
  }, 60_000)
})

describe('a call a mistake in the case ended', () => {
  test('fails the file and the report, under `test.fails`, caught and passed, caught and skipped, and beside a healthy call or retry, and leaves a declared page exception accepted', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/case-mistake-fails.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    const reason =
      'the caret tap was refused: text is selected (0 to 1 in UTF-16 offsets), so there is no caret to tap'
    const names = [
      'Scenario: A refused caret tap under test.fails',
      'Scenario: A refused caret tap, caught, and the test passes',
      'Scenario: A refused caret tap, caught, then a skip',
      'Scenario: A refused caret tap, caught, then a healthy call',
      'Scenario: A refused caret tap on the first attempt, a healthy retry',
      'Scenario: A refused caret tap, caught, then the declared page exception',
    ]

    expect({
      file: result.file,
      error: result.errors.join(' '),
      raw: result.tests.map(({name, state}) => [name, state]),
      verdict: verdictOutcomes(out),
    }).toEqual({
      file: 'failed',
      error: expect.stringContaining(`"${names[0]}": ${reason}`),
      raw: [
        [names[0], 'passed'],
        [names[1], 'passed'],
        [names[2], 'skipped'],
        [names[3], 'passed'],
        [names[4], 'passed'],
        [names[5], 'passed'],
        [
          'Scenario: The declared page exception, with no mistake in the case',
          'passed',
        ],
      ],
      verdict: [
        ...names.map((name) => ({name, outcome: 'failed', reason})),
        {
          name: 'Scenario: The declared page exception, with no mistake in the case',
          outcome: 'expected failure',
          reason: expect.stringContaining('getSnapshot failed'),
        },
      ],
    })
    for (const name of names) {
      expect(result.errors.join(' ')).toContain(`"${name}": ${reason}`)
    }
  }, 60_000)
})

describe('a page exception a test declares with `expectPageException` on iOS', () => {
  test('matches or rejects the recorded exception, and rejects a call whose cleanup finishes only after its test ended', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/ios-expected-page-exceptions.ts',
      setupFiles: [
        'src/fixtures/suites/ios-simulator.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {device: 'ios', keyboard: 'en-US', out},
    })
    const calls = readCalls(out)
    const missing = (action: string) =>
      `Uncaught in \`window.__thumbjar.action("${action}", null)\`: Error: ${action === 'missing' ? 'Unknown page action: missing' : 'boom'}\naction@http://localhost:8765/editor.html:1:1`
    const expected = (name: string) =>
      `"${name}" expected a page exception matching /Unknown page action: missing/.`

    expect({
      result,
      decisions: readTests(out)?.map(({name, expectation}) => [
        name,
        expectation?.decision,
        expectation?.diagnostic,
      ]),
      calls: calls.map(({state, pageException}) => [state, pageException]),
      verdict: verdictOutcomes(out),
    }).toEqual({
      result: {
        file: 'failed',
        errors: [
          [
            `${expected('Scenario: The page action throws another exception')} The page threw ${missing('boom')}.`,
            `${expected('Scenario: The call is still cleaning up when the test times out')} Its call never finished.`,
          ].join(' '),
        ],
        tests: [
          {
            name: 'Scenario: The page action throws the exception the test expects',
            state: 'passed',
          },
          {
            name: 'Scenario: The page action throws another exception',
            state: 'passed',
          },
          {
            name: 'Scenario: The call is still cleaning up when the test times out',
            state: 'passed',
          },
          {
            name: 'Scenario: The cleanup finishes before the file ends',
            state: 'passed',
          },
        ],
      },
      decisions: [
        [
          'Scenario: The page action throws the exception the test expects',
          'matched',
          undefined,
        ],
        [
          'Scenario: The page action throws another exception',
          'rejected',
          `${expected('Scenario: The page action throws another exception')} The page threw ${missing('boom')}.`,
        ],
        [
          'Scenario: The call is still cleaning up when the test times out',
          'rejected',
          `${expected('Scenario: The call is still cleaning up when the test times out')} Its call never finished.`,
        ],
        [
          'Scenario: The cleanup finishes before the file ends',
          undefined,
          undefined,
        ],
      ],
      calls: [
        ['page-exception', missing('missing')],
        ['page-exception', missing('boom')],
        ['page-exception', missing('missing')],
      ],
      verdict: [
        {
          name: 'Scenario: The page action throws the exception the test expects',
          outcome: 'expected failure',
          reason: missing('missing'),
        },
        {
          name: 'Scenario: The page action throws another exception',
          outcome: 'failed',
          reason: `${expected('Scenario: The page action throws another exception')} The page threw ${missing('boom')}.`,
        },
        {
          name: 'Scenario: The call is still cleaning up when the test times out',
          outcome: 'failed',
          reason: `${expected('Scenario: The call is still cleaning up when the test times out')} Its call never finished.`,
        },
        {
          name: 'Scenario: The cleanup finishes before the file ends',
          outcome: 'passed',
        },
      ],
    })
  }, 30_000)
})

describe('a page exception a test declares with `expectPageException`, in a test that runs more than once', () => {
  test('refuses it for `retry` and `repeats`, and fails the file and the report', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/expected-page-exceptions-repeated.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    const names = [
      'Scenario: A repeat ends on the declared exception',
      'Scenario: A retry ends on the declared exception',
      'Scenario: A repeat whose teardown makes another call',
    ]
    // The record's name carries the suite the test is in.
    const nested = (name: string) =>
      name.includes('teardown')
        ? `with a teardown that makes a call > ${name}`
        : name
    const refusal = (name: string) =>
      `"${name}" expected a page exception matching /getSnapshot failed/. \`expectPageException\` can't be used in a test that runs more than once (retry or repeats); remove retry/repeats from this test.`

    expect({
      result,
      decisions: readTests(out)?.map(({name, expectation}) => [
        name,
        expectation?.decision,
        expectation?.diagnostic,
      ]),
      verdict: verdictOutcomes(out),
    }).toEqual({
      result: {
        file: 'failed',
        errors: [names.map(refusal).join(' ')],
        tests: names.map((name) => ({name, state: 'passed'})),
      },
      decisions: names.map((name) => [nested(name), 'rejected', refusal(name)]),
      verdict: names.map((name) => ({
        name: nested(name),
        outcome: 'failed',
        reason: refusal(name),
      })),
    })
  }, 30_000)
})

describe('a declaration made wrongly in a test that then skips', () => {
  test('fails the file and records the refusal, though the test ended skipped', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/expected-page-exceptions-skipped.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    const refusal = (name: string, sentence: string) =>
      `"${name}" expected a page exception matching /getSnapshot failed/. ${sentence}`
    const repeat =
      "`expectPageException` can't be used in a test that runs more than once (retry or repeats); remove retry/repeats from this test."
    const cases: Array<[string, string]> = [
      ['Scenario: A retry count, caught, then skipped', repeat],
      ['Scenario: A retry object, caught, then skipped', repeat],
      ['Scenario: A repeat, caught, then skipped', repeat],
      [
        'Scenario: A declaration outside test.fails, caught, then skipped',
        '`expectPageException` only goes in a `test.fails` test.',
      ],
      [
        'Scenario: A second declaration, caught, then skipped',
        '`expectPageException` was called 2 times; a test declares one.',
      ],
    ]
    expect({
      file: result.file,
      errors: result.errors,
      decisions: readTests(out)?.map(({name, expectation}) => [
        name,
        expectation?.decision,
        expectation?.diagnostic,
      ]),
    }).toEqual({
      file: 'failed',
      errors: [cases.map(([name, s]) => refusal(name, s)).join(' ')],
      decisions: cases.map(([name, s]) => [name, 'rejected', refusal(name, s)]),
    })
    // The report keeps each refusal: a refused test that skipped is failed with the sentence, never counted passed.
    const reportOut = writeReport({out, status: 1})
    const verdict = JSON.parse(
      readFileSync(join(out, 'verdict.json'), 'utf8'),
    ) as {tests: Array<{name: string; outcome?: string; reason?: string}>}
    expect(
      verdict.tests.map(({name, outcome, reason}) => ({name, outcome, reason})),
    ).toEqual(
      cases.map(([name, s]) => ({
        name,
        outcome: 'failed',
        reason: refusal(name, s),
      })),
    )
    expect(reportOut).toContain(`${cases.length} failed`)
    expect(reportOut).toContain('0 passed')
  }, 30_000)
})

describe('a valid declaration in a test that skips', () => {
  test('is judged by its call: a completed call is missing, a caught match is rejected, and the file and the report fail', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/expected-page-exceptions-skip-after-call.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    const refusal = (name: string, sentence: string) =>
      `"${name}" expected a page exception matching /getSnapshot failed/. ${sentence}`
    const cases: Array<[string, 'missing' | 'rejected', string]> = [
      [
        'Scenario: A completed call, then a skip',
        'missing',
        'The call completed without a page exception, and its test was skipped.',
      ],
      [
        'Scenario: The declared exception, caught, then a skip',
        'rejected',
        'The test caught the exception and was skipped; its body did not fail.',
      ],
    ]
    expect({
      file: result.file,
      decisions: readTests(out)?.map(({name, expectation}) => [
        name,
        expectation?.decision,
        expectation?.diagnostic,
      ]),
    }).toEqual({
      file: 'failed',
      decisions: cases.map(([name, decision, s]) => [
        name,
        decision,
        refusal(name, s),
      ]),
    })
    const reportOut = writeReport({out, status: 1})
    const verdict = JSON.parse(
      readFileSync(join(out, 'verdict.json'), 'utf8'),
    ) as {tests: Array<{name: string; outcome?: string; reason?: string}>}
    expect(
      verdict.tests.map(({name, outcome, reason}) => ({name, outcome, reason})),
    ).toEqual(
      cases.map(([name, , s]) => ({
        name,
        outcome: 'failed',
        reason: refusal(name, s),
      })),
    )
    expect(reportOut).toContain(`${cases.length} failed`)
  }, 30_000)

  test('fails the file on its own when the declared call completed and the test then skipped', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/expected-page-exceptions-completed-skip.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    expect({
      file: result.file,
      decisions: readTests(out)?.map(({expectation}) => expectation?.decision),
    }).toEqual({file: 'failed', decisions: ['missing']})
  }, 30_000)

  test('stays `not run` and passes the file when its call was skipped for a case the keyboard cannot drive', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/expected-page-exceptions-unsupported.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    expect(result.file).toBe('passed')
    expect(
      readTests(out)?.map(({expectation}) => expectation?.decision),
    ).toEqual(['not run'])
    writeReport({out, status: 0})
    const verdict = JSON.parse(
      readFileSync(join(out, 'verdict.json'), 'utf8'),
    ) as {tests: Array<{outcome?: string}>}
    expect(verdict.tests.map(({outcome}) => outcome)).toEqual([undefined])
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
        session: JA_CONTEXT,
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
        session: JA_CONTEXT,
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

  test('keeps the refusal of an earlier call in the error of the file it fails', async () => {
    const {errors} = await runSuite({
      root,
      file: 'src/fixtures/suites/case-mistake-then-outlives-sigkill.ts',
      setupFiles: [
        'src/fixtures/suites/adb-outlives-sigkill-once.ts',
        'src/vitest/setup.ts',
      ],
      session: JA_CONTEXT,
    })
    expect(errors).toEqual([
      'adb shell am force-stop com.android.chrome (pid 4242) outlived SIGKILL and may still have touched the device during later tests, so no result in this file can be trusted. A call ended as a mistake in the case, not in the page, so its test fails whatever it did with the rejection: "Scenario: A refused call comes first": text is selected.',
    ])
  }, 30_000)
})

describe('a test.fails device test with the device setup file', () => {
  test('fails its file when the test times out while the driver still types', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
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
        session: {...JA_CONTEXT, out},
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
        session: {...JA_CONTEXT, out},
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
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/timeout-then-late-cleanup.ts',
        setupFiles: [
          'src/fixtures/suites/chrome-stop-finishes-late.ts',
          'src/vitest/setup.ts',
        ],
        session: {...JA_CONTEXT, out},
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
        session: JA_CONTEXT,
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
        session: JA_CONTEXT,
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
        session: JA_CONTEXT,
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

describe(runSteps.name, () => {
  test('retries a driver fault before input, and skips a case with a step Gboard cannot drive before the device', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/retried-run.ts',
        setupFiles: ['src/fixtures/suites/run-faults-once.ts'],
        session: EN_CONTEXT,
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
          name: 'Scenario: A call with its steps in place of the context throws before its steps are checked',
          state: 'passed',
        },
        {
          name: 'Scenario: Pressing Enter after a driver fault',
          state: 'passed',
        },
        {
          name: 'Scenario: A candidate on the English keyboard is unsupported and never reaches the device',
          state: 'skipped',
          note: "Gboard cannot drive step 1 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
        },
        {
          name: 'Scenario: Text without a key, after a step Gboard drives, is unsupported and never reaches the device',
          state: 'skipped',
          note: "Gboard cannot drive step 2 (type): '\\n' is a control character, which no Gboard key types",
        },
        {
          name: 'Scenario: The device saw only the case Gboard can drive',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('fails a case with a malformed step before the device, and still skips one only Gboard cannot drive', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/malformed-steps.ts',
        setupFiles: ['src/fixtures/suites/run-faults-once.ts'],
        provide: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A null step fails the case before the device',
          state: 'passed',
        },
        {
          name: 'Scenario: A backspace of no taps fails the case before the device',
          state: 'passed',
        },
        {
          name: 'Scenario: A page step with no action name fails the case before the device',
          state: 'passed',
        },
        {
          name: 'Scenario: A compose step that types `text` fails the case before the device',
          state: 'passed',
        },
        {
          name: 'Scenario: Keys outside a to z fail the case before the device',
          state: 'passed',
        },
        {
          name: 'Scenario: Every malformed step is named, before the step only Gboard cannot drive',
          state: 'passed',
        },
        {
          name: 'Scenario: A candidate on the English keyboard is still skipped, not failed',
          state: 'skipped',
          note: "Gboard cannot drive step 1 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
        },
        {
          name: 'Scenario: The device saw none of the malformed cases',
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
        session: EN_CONTEXT,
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
        session: EN_CONTEXT,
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
        session: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'failed',
      errors: [],
      tests: [
        {
          name: 'Scenario: An unsupported case in a concurrent test skips that test',
          state: 'skipped',
          note: "Gboard cannot drive step 1 (type): '\\n' is a control character, which no Gboard key types",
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
        session: EN_CONTEXT,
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
        session: EN_CONTEXT,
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
        session: EN_CONTEXT,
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
        session: EN_CONTEXT,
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

describe('the retry of a `jar(context).run()` call', () => {
  test('runs only in a Chrome proven new, never after input, and never once adb lost the device', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/run-retry-policy.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        session: EN_CONTEXT,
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
          name: "Scenario: A run a compose step queues is strict for its own attempt, so adb's lost-device error while uiautomator2 starts ends it device offline",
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

describe('the caret tap on Android', () => {
  test('taps once with input marked sent, fails a mistake in the case as the case’s own, and fails a moved selection or a touch that never arrived', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/caret-tap.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        session: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A caret tap taps the caret once with input marked sent, and records it after the page saw the touch end',
          state: 'passed',
        },
        {
          name: 'Scenario: A caret tap refused for a mistake in the case sends no touch, fails the call as the case’s own, and is not retried',
          state: 'passed',
        },
        {
          name: 'Scenario: A caret tap after typing, refused for a mistake in the case, still fails the call as the case’s own',
          state: 'passed',
        },
        {
          name: 'Scenario: A caret tap refused because the driver has no reliable origin sends no touch and ends on a driver fault',
          state: 'passed',
        },
        {
          name: 'Scenario: A caret tap that moved the selection fails the step, and the call, which sent input, ends inconclusive',
          state: 'passed',
        },
        {
          name: 'Scenario: A caret tap whose touch never ends in the field waits until the attempt stops it, says the tap was not observed, and is not retried',
          state: 'passed',
        },
      ],
    })
  }, 60_000)
})

describe('the tap and the long press on a grapheme on Android', () => {
  test('hold or tap once with input marked sent, end a long press on its pointercancel, fail a refusal as the case’s own, and a touch that never ended in the field', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/glyph-touch.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        session: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A page tap that inserts a digit records one tap, not a keyboard mistap',
          state: 'passed',
        },
        {
          name: 'Scenario: A page tap refuses the active keyboard before sending input',
          state: 'passed',
        },
        {
          name: 'Scenario: A double tap sends two consecutive clicks and records one gesture',
          state: 'passed',
        },
        {
          name: 'Scenario: A double tap that selects no text fails its step and is not repeated',
          state: 'passed',
        },
        {
          name: 'Scenario: A long press holds the grapheme once with input marked sent, ends on the pointercancel, and records the selection Chrome made',
          state: 'passed',
        },
        {
          name: 'Scenario: A tap past the last grapheme sends no touch, fails the call as the case’s own, and is not retried',
          state: 'passed',
        },
        {
          name: 'Scenario: A tap whose touch never ends in the field waits until the attempt stops it, and the call, which sent input, ends inconclusive',
          state: 'passed',
        },
      ],
    })
  }, 60_000)
})

describe('the step records of a `jar(context).run()` call', () => {
  test("hold the field's focus, read the page back into a failed step and record unavailable candidates", async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/run-step-records.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        session: EN_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A user field under one CSS pixel tall fails the call as a mistake in the case, with no tap and no retry',
          state: 'passed',
        },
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
      ],
    })
  }, 60_000)

  test('run under ja: fail a candidate Gboard does not offer', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/run-step-records.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        session: JA_CONTEXT,
      }),
    ).toEqual({
      file: 'passed',
      errors: [],
      tests: [
        {
          name: 'Scenario: A user field under one CSS pixel tall fails the call as a mistake in the case, with no tap and no retry',
          state: 'passed',
        },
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
          note: 'Gboard cannot drive step 3 (type): Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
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
        session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
      })
    } finally {
      vi.unstubAllEnvs()
    }
    report(out)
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
        'failed': 4,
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
          reason:
            'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
          firstDivergingStep: {
            index: 1,
            type: 'type',
            status: 'failed',
            reason: 'Error: injected tap 2 was rejected',
            keys: ['Symbol keyboard'],
            events: [],
            textAfter: null,
          },
          taps: [
            {keys: 0, events: 0},
            {keys: 1, events: 0},
          ],
          artifacts: name.includes('retry') ? 6 : 3,
        })),
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/readback-page-exception.ts',
          name: 'Scenario: A page exception in the read of a step that failed after input ends the call on it, not inconclusive',
          outcome: 'failed',
          reason:
            'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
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
            {keys: 3, events: 0},
          ],
          artifacts: 5,
        },
        {
          project: '',
          platform: 'android',
          file: 'src/fixtures/suites/readback-page-exception.ts',
          name: 'Scenario: A page exception in the read after a missing key ends the call on it, not skipped',
          outcome: 'failed',
          reason:
            'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
          firstDivergingStep: {
            index: 0,
            type: 'type',
            status: 'failed',
            reason:
              "Error: '\u20ac' has no key on any page thumbjar can see. Pages searched: letters, capitals, symbols",
            keys: [],
            events: [],
            textAfter: null,
          },
          artifacts: 3,
        },
      ],
    })
    expect(result).toEqual({
      file: 'failed',
      errors: [
        'The page threw while the driver typed, which can be an editor failure, so it is not retried: "Scenario: A page exception in the read of a step that failed before input ends the call on it": Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed, "Scenario: A page exception in the read of a step that failed on the retry ends the call on it": Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed, "Scenario: A page exception in the read of a step that failed after input ends the call on it, not inconclusive": Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed, "Scenario: A page exception in the read after a missing key ends the call on it, not skipped": Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed.',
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
        {
          name: 'Scenario: A page exception in the read after a missing key ends the call on it, not skipped',
          state: 'passed',
        },
      ],
    })
  }, 60_000)
})

describe('a test.fails device test with the device setup file, run through `jar(context).run()`', () => {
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
        session: EN_CONTEXT,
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
        session: {...EN_CONTEXT, out},
      })
    } finally {
      vi.unstubAllEnvs()
    }

    const summary = report(out, 1)
    writeFileSync(summaryFile, summary ?? '')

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
            note: "Gboard cannot drive step 1 (type): '\\n' is a control character, which no Gboard key types",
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
            artifacts: [
              'en-US/passed/1/passed-keyboard.xml',
              'en-US/passed/1/passed.json',
            ],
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
            artifacts: [
              'en-US/failed/1/failed-keyboard.xml',
              'en-US/failed/1/failed.json',
            ],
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
              'en-US/expected-failure/1/expected-failure-keyboard.xml',
              'en-US/expected-failure/1/expected-failure.json',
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
              'en-US/inconclusive-after-input/1/inconclusive-after-input-fail.xml',
              'en-US/inconclusive-after-input/1/inconclusive-after-input-keyboard.xml',
              'en-US/inconclusive-after-input/1/inconclusive-after-input.json',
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
            artifacts: ['en-US/device-offline/1/device-offline-fail.xml'],
          },
          {
            project: '',
            platform: 'android',
            file: EVERY_OUTCOME,
            name: 'Scenario: Driver fault',
            outcome: 'driver fault',
            reason: 'read 1 of the page failed',
            artifacts: [
              'en-US/driver-fault/1/driver-fault-fail.xml',
              'en-US/driver-fault/1/driver-fault-keyboard.xml',
              'en-US/driver-fault/1/driver-fault-retry-fail.xml',
              'en-US/driver-fault/1/driver-fault-retry-keyboard.xml',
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
              'en-US/inconclusive-while-the-device-answered/1/inconclusive-while-the-device-answered-fail.xml',
              'en-US/inconclusive-while-the-device-answered/1/inconclusive-while-the-device-answered-keyboard.xml',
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
              'en-US/inconclusive-while-the-device-was-not-checked/1/inconclusive-while-the-device-was-not-checked-fail.xml',
              'en-US/inconclusive-while-the-device-was-not-checked/1/inconclusive-while-the-device-was-not-checked-keyboard.xml',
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
              'en-US/passed-on-its-last-call-after-a-driver-fault/1/passed-on-its-last-call-after-a-driver-fault-fail.xml',
              'en-US/passed-on-its-last-call-after-a-driver-fault/1/passed-on-its-last-call-after-a-driver-fault-keyboard.xml',
              'en-US/passed-on-its-last-call-after-a-driver-fault/1/passed-on-its-last-call-after-a-driver-fault-retry-fail.xml',
              'en-US/passed-on-its-last-call-after-a-driver-fault/1/passed-on-its-last-call-after-a-driver-fault-retry-keyboard.xml',
              'en-US/passed-on-its-last-call-after-a-driver-fault/2/passed-on-its-last-call-after-a-driver-fault-keyboard.xml',
              'en-US/passed-on-its-last-call-after-a-driver-fault/2/passed-on-its-last-call-after-a-driver-fault.json',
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
              'en-US/passed-in-a-group/1/passed-in-a-group-keyboard.xml',
              'en-US/passed-in-a-group/1/passed-in-a-group.json',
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
              'en-US/expected-failure-in-a-group/1/expected-failure-in-a-group-keyboard.xml',
              'en-US/expected-failure-in-a-group/1/expected-failure-in-a-group.json',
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
              'en-US/passed-in-a-group/2/passed-in-a-group-fail.xml',
              'en-US/passed-in-a-group/2/passed-in-a-group-keyboard.xml',
              'en-US/passed-in-a-group/2/passed-in-a-group.json',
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
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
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
        session: {...EN_CONTEXT, out},
      })
    } finally {
      vi.unstubAllEnvs()
    }
    writeFileSync(stepSummary, report(out) ?? '')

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
        session: EN_CONTEXT,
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
        session: EN_CONTEXT,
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

test('An English run reports when Gboard is still on Japanese', async () => {
  expect(
    await runSuite({
      root,
      file: 'src/fixtures/suites/english-after-japanese.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      session: EN_CONTEXT,
    }),
  ).toEqual({
    file: 'passed',
    errors: [],
    tests: [
      {
        name: 'Scenario: An English run reports when Gboard is still on Japanese',
        state: 'passed',
      },
    ],
  })
}, 30_000)

test.each([EN_CONTEXT, JA_CONTEXT])(
  'classified digit mistaps with $thumbjar.keyboard Gboard',
  async (provided) => {
    const result = await runSuite({
      root,
      file: 'src/fixtures/suites/run-mistaps.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      session: provided,
    })
    expect({file: result.file, errors: result.errors}).toEqual({
      file: 'passed',
      errors: [],
    })
  },
  60_000,
)

test.each([
  {name: 'English map', context: EN_CONTEXT, map: fixtureKeyMap},
  {name: 'Japanese map', context: JA_CONTEXT, map: fixtureJapaneseKeyMap},
  {
    name: 'Japanese text pages',
    context: JA_CONTEXT,
    map: {
      ...fixtureJapaneseKeyMap,
      panelComplete: false,
      pages: fixtureJapaneseKeyMap.pages.slice(0, 3).map((page) => ({
        ...page,
        keys: page.keys.filter(({label}) => label !== '記号キーボード'),
      })),
    },
  },
  {name: 'no map', context: EN_CONTEXT, map: undefined},
  {name: 'wrong keyboard map', context: EN_CONTEXT, map: fixtureJapaneseKeyMap},
])(
  'mapped literal input with $name',
  async ({context, map}) => {
    const directory = mkdtempSync(join(tmpdir(), 'thumbjar-keys-'))
    try {
      vi.stubEnv('ANDROID_AVD_HOME', directory)
      const cacheFile = join(
        directory,
        'test.thumbjar-keys-v1-test-qwerty.json',
      )
      const result = await runSuite({
        root,
        file: 'src/fixtures/suites/mapped-input.ts',
        setupFiles: ['src/fixtures/suites/gboard-device.ts'],
        testTimeout: 15_000,
        session: {...context, ...(map && {keys: {...map, cacheFile}})},
      })
      expect(result.errors).toEqual([])
      expect(result.tests.length).toBeGreaterThan(0)
      expect(result.tests.filter(({state}) => state !== 'passed')).toEqual([])
      expect(result.file).toBe('passed')
    } finally {
      vi.unstubAllEnvs()
      rmSync(directory, {force: true, recursive: true})
    }
  },
  60_000,
)

test('skips a test whose `.type` character Gboard has no key for, after the search, instead of faulting', async () => {
  expect(
    await runSuite({
      root,
      file: 'src/fixtures/suites/type-keyless.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, keys: fixtureKeyMap},
    }),
  ).toEqual({
    file: 'passed',
    errors: [],
    tests: [
      {
        name: 'Scenario: A character Gboard has no key for skips the test',
        state: 'skipped',
        note: "Gboard cannot drive step 2 (type): '\u20ac' has no key on any page thumbjar can see. Pages searched: letters, capitals, symbols",
      },
      {
        name: 'Scenario: A test.fails case the missing key skipped is no expected failure',
        state: 'skipped',
        note: "Gboard cannot drive step 1 (type): '\u20ac' has no key on any page thumbjar can see. Pages searched: letters, capitals, symbols",
      },
      {
        name: 'Scenario: Neither call ended on a driver fault, and no key was tapped',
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
    session: EN_CONTEXT,
  })
  expect(result.file).toEqual('failed')
  expect(result.tests).toEqual([
    {
      name: 'Scenario: inconclusive 7 cannot be an expected failure',
      state: 'passed',
    },
  ])
  expect(result.errors).toEqual([
    'In "Scenario: inconclusive 7 cannot be an expected failure" the driver ended inconclusive: mistap: digit 7 in typed text \'7\' that neither the starting text nor the letters hold. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
  ])
}, 30_000)

test('page actions share whole-case retry and input boundaries', async () => {
  expect(
    await runSuite({
      root,
      file: 'src/fixtures/suites/page-actions.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      session: EN_CONTEXT,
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

test('keeps the directory of a call inside out, whatever the project or test is named', () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-claim-'))
  const claim = (projectName: string, testName = 'Scenario: Typing') =>
    claimArtifactName(
      out,
      {name: testName, file: {projectName}} as TestContext['task'],
      'en-US',
    )
  const claims = [
    [claim('ja-JP'), 'ja-JP/typing/1/typing'],
    [claim('../escape'), '..-escape/typing/1/typing'],
    [claim('a/b'), 'a-b/typing/1/typing'],
    [claim('a\\b'), 'a-b/typing/2/typing'],
    [claim('/abs/project'), '-abs-project/typing/1/typing'],
    [claim('..'), '-/typing/1/typing'],
    [claim('.'), '-/typing/2/typing'],
    [claim('...'), '-/typing/3/typing'],
    [claim('ja-JP', 'Scenario: ?!.../\\'), 'ja-JP/test/1/test'],
  ] as const
  expect(claims.map(([claimed]) => claimed)).toEqual(
    claims.map(([, expected]) => expected),
  )
  for (const [claimed] of claims) {
    const directory = relative(out, join(out, claimed, '..'))
    expect(isAbsolute(directory)).toBe(false)
    expect(directory.split(sep)).not.toContain('..')
    expect(existsSync(join(out, directory))).toBe(true)
  }
})

test('gives each of several processes that claim at once a directory of its own', async () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-claim-'))
  const go = join(out, 'go')
  const processes = 8
  const callsEach = 25
  // Each process waits for `go`, so all of them claim in the same parent at the same time.
  const script = `
    import {existsSync} from 'node:fs'
    const {claimArtifactName} = await import(${JSON.stringify(join(root, 'src/driver.ts'))})
    const [out, go, calls] = process.argv.slice(1)
    process.stdout.write('ready\\n')
    while (!existsSync(go)) {}
    const task = {name: 'Scenario: Typing', file: {projectName: 'en-US'}}
    const names = []
    for (let call = 0; call < Number(calls); call++) {
      names.push(claimArtifactName(out, task, 'en-US'))
    }
    process.stdout.write(JSON.stringify(names))
  `
  const children = Array.from({length: processes}, () =>
    spawn(
      process.execPath,
      ['--input-type=module', '-e', script, out, go, String(callsEach)],
      {stdio: ['ignore', 'pipe', 'inherit']},
    ),
  )
  const outputs = children.map(
    (child) =>
      new Promise<string>((resolve, reject) => {
        let output = ''
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
          output += chunk
        })
        child.on('error', reject)
        // `close`, not `exit`: `exit` can arrive while the last of the child's stdout is still
        // in the pipe, leaving the names it wrote unread.
        child.on('close', (code) =>
          code === 0
            ? resolve(output)
            : reject(new Error(`claiming process exited with ${code}`)),
        )
      }),
  )
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          child.stdout.once('data', () => resolve())
        }),
    ),
  )
  writeFileSync(go, '')
  const names = (await Promise.all(outputs)).flatMap(
    (output) => JSON.parse(output.replace(/^ready\n/, '')) as string[],
  )
  expect(names.toSorted()).toEqual(
    Array.from(
      {length: processes * callsEach},
      (_, index) => `en-US/typing/${index + 1}/typing`,
    ).toSorted(),
  )
}, 30_000)

test('artifact names are the test name in lowercase with dashes', () => {
  expect(slug('Scenario: Two calls')).toEqual('two-calls')
  expect(slug('Scenario: Pressing Enter while kyou is composing')).toEqual(
    'pressing-enter-while-kyou-is-composing',
  )
})

/** The note a `.type` character Gboard found no key for carries, in the call and in the test's skip. */
const KEYLESS_NOTE =
  "Gboard cannot drive step 1 (type): '\u20ac' has no key on any page thumbjar can see. Pages searched: letters, capitals, symbols"

/** Why a call whose Chrome restart could not be read ends inconclusive, which two fixtures provoke. */
const RESTART_NOT_FRESH =
  'the restart before the retry did not show a fresh Chrome: adb timed out during the Chrome restart: adb shell pidof com.android.chrome ran past 5s before the restart, old pid unread, new pid unread'

describe('calls.jsonl', () => {
  test('appends one line per call, with each outcome a reader of the calls alone can tell apart', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-calls-'))
    await runSuite({
      root,
      file: EVERY_OUTCOME,
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out},
    })
    const calls = readCalls(out)

    expect(
      calls.map(({name, outcome, state, note}) => ({
        name,
        outcome,
        state,
        ...(outcome === 'passed' ? {} : {note: String(note).split('\n')[0]}),
      })),
    ).toEqual([
      {name: 'Scenario: Passed', outcome: 'passed', state: 'complete'},
      {name: 'Scenario: Failed', outcome: 'passed', state: 'complete'},
      {
        name: 'Scenario: Expected failure',
        outcome: 'passed',
        state: 'complete',
      },
      {
        name: 'Scenario: Inconclusive after input',
        outcome: 'driver fault',
        state: 'inconclusive',
        note: 'the driver faulted after it sent input, so it was not retried',
      },
      {
        name: 'Scenario: Device offline',
        outcome: 'driver fault',
        state: 'device-offline',
        note: 'adb lost the device, so it was not retried: adb shell dumpsys input_method exited with 1: error: device offline',
      },
      {
        name: 'Scenario: Driver fault',
        outcome: 'driver fault',
        state: 'faulted',
        note: 'read 1 of the page failed',
      },
      {
        name: 'Scenario: Inconclusive while the device answered',
        outcome: 'driver fault',
        state: 'inconclusive',
        note: RESTART_NOT_FRESH,
      },
      {
        name: 'Scenario: Inconclusive while the device was not checked',
        outcome: 'driver fault',
        state: 'inconclusive',
        note: RESTART_NOT_FRESH,
      },
      {
        name: 'Scenario: Passed on its last call after a driver fault',
        outcome: 'driver fault',
        state: 'faulted',
        note: 'read 1 of the page failed',
      },
      {
        name: 'Scenario: Passed on its last call after a driver fault',
        outcome: 'passed',
        state: 'complete',
      },
      {
        name: 'Scenario: Passed in a group',
        outcome: 'passed',
        state: 'complete',
      },
      {
        name: 'Scenario: Expected failure in a group',
        outcome: 'passed',
        state: 'complete',
      },
      {
        name: 'Scenario: Passed in a group',
        outcome: 'driver fault',
        state: 'inconclusive',
        note: 'the driver faulted after it sent input, so it was not retried',
      },
      {
        name: 'Scenario: A case Gboard cannot drive',
        outcome: 'unsupported',
        state: undefined,
        note: "Gboard cannot drive step 1 (type): '\\n' is a control character, which no Gboard key types",
      },
    ])
  }, 60_000)

  test('carries the artifact directory, the taps, the first diverging step and the clock of each call', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-calls-'))
    await runSuite({
      root,
      file: 'src/fixtures/suites/verdict-calls.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out},
    })
    const calls = readCalls(out)

    expect(
      calls.map((call) => ({
        name: call.name,
        directory: call.directory,
        artifacts: call.artifacts,
        written: call.artifacts.every((artifact) =>
          existsSync(join(out, artifact)),
        ),
        inside: call.artifacts.every((artifact) =>
          artifact.startsWith(`${call.directory}/`),
        ),
        // The fixture suites type on a fake clock, so only the call's own two readings compare.
        timed: call.started <= call.ended,
        platform: call.platform,
        keyboard: call.keyboard,
        unique: new Set(calls.map((other) => other.id)).size === calls.length,
      })),
    ).toEqual([
      {
        name: 'Scenario: Two calls',
        directory: 'en-US/two-calls/1',
        artifacts: [
          'en-US/two-calls/1/two-calls-keyboard.xml',
          'en-US/two-calls/1/two-calls.json',
        ],
        written: true,
        inside: true,
        timed: true,
        platform: 'android',
        keyboard: 'en-US',
        unique: true,
      },
      {
        name: 'Scenario: Two calls',
        directory: 'en-US/two-calls/2',
        artifacts: [
          'en-US/two-calls/2/two-calls-keyboard.xml',
          'en-US/two-calls/2/two-calls.json',
        ],
        written: true,
        inside: true,
        timed: true,
        platform: 'android',
        keyboard: 'en-US',
        unique: true,
      },
      {
        name: 'Scenario: Two calls retry',
        directory: 'en-US/two-calls-retry/1',
        artifacts: [
          'en-US/two-calls-retry/1/two-calls-retry-fail.xml',
          'en-US/two-calls-retry/1/two-calls-retry-keyboard.xml',
          'en-US/two-calls-retry/1/two-calls-retry.json',
        ],
        written: true,
        inside: true,
        timed: true,
        platform: 'android',
        keyboard: 'en-US',
        unique: true,
      },
      {
        name: 'Scenario: Caught driver fault',
        directory: 'en-US/caught-driver-fault/1',
        artifacts: [
          'en-US/caught-driver-fault/1/caught-driver-fault-fail.xml',
          'en-US/caught-driver-fault/1/caught-driver-fault-keyboard.xml',
          'en-US/caught-driver-fault/1/caught-driver-fault-retry-fail.xml',
          'en-US/caught-driver-fault/1/caught-driver-fault-retry-keyboard.xml',
        ],
        written: true,
        inside: true,
        timed: true,
        platform: 'android',
        keyboard: 'en-US',
        unique: true,
      },
    ])
  }, 60_000)

  test('appends to the calls of the workers that ran before it, rather than replacing them', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-calls-'))
    // A worker of the same command that already wrote its call.
    appendFileSync(
      join(out, 'calls.jsonl'),
      `${JSON.stringify({version: 1, id: 'earlier', name: 'Scenario: Another worker', started: 1, ended: 2, platform: 'android', keyboard: 'en-US', outcome: 'passed', state: 'complete', artifacts: []})}\n`,
    )
    await runSuite({
      root,
      file: 'src/fixtures/suites/verdict-calls.ts',
      setupFiles: ['src/fixtures/suites/gboard-device.ts'],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out},
    })

    expect(readCalls(out).map((call) => call.name)).toEqual([
      'Scenario: Another worker',
      'Scenario: Two calls',
      'Scenario: Two calls',
      'Scenario: Two calls retry',
      'Scenario: Caught driver fault',
    ])
  }, 60_000)

  test('writes a `.type` character Gboard found no key for as an `unsupported` call that kept its artifacts', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-calls-'))
    await runSuite({
      root,
      file: 'src/fixtures/suites/type-keyless-calls.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out, keys: fixtureKeyMap},
    })
    const calls = readCalls(out)
    // The call that ended each test is its last, which the verdict reads the test's outcome off.
    const ending = new Map(
      readTests(out)?.map((test) => [test.name, test.calls.at(-1)]),
    )

    expect(
      calls.map((call) => ({
        name: call.name,
        outcome: call.outcome,
        state: call.state,
        note: call.note,
        // The device work the search did before it gave up, which the call keeps.
        artifacts: call.artifacts.length,
        written: call.artifacts.every((artifact) =>
          existsSync(join(out, artifact)),
        ),
        // Whether this is the call its test ended on, the one claimed last.
        ended: ending.get(call.name) === call.id,
      })),
    ).toEqual([
      {
        name: 'Scenario: A character Gboard has no key for',
        outcome: 'unsupported',
        state: 'skipped',
        note: KEYLESS_NOTE,
        artifacts: 3,
        written: true,
        ended: true,
      },
      // The earlier call of the second test, which passed and keeps its own line beside the skip.
      {
        name: 'Scenario: A character Gboard has no key for, after an earlier call',
        outcome: 'passed',
        state: 'complete',
        note: undefined,
        artifacts: 2,
        written: true,
        ended: false,
      },
      {
        name: 'Scenario: A character Gboard has no key for, after an earlier call',
        outcome: 'unsupported',
        state: 'skipped',
        note: KEYLESS_NOTE,
        artifacts: 3,
        written: true,
        ended: true,
      },
    ])
    // A skipped test ran nothing to have an outcome, whichever of its calls was `unsupported`.
    expect(verdictOutcomes(out)).toEqual([
      {
        name: 'Scenario: A character Gboard has no key for',
        outcome: undefined,
        reason: undefined,
      },
      {
        name: 'Scenario: A character Gboard has no key for, after an earlier call',
        outcome: undefined,
        reason: undefined,
      },
    ])
  }, 60_000)

  test('keeps the driver record of a call an unsupported case reached after the driver had one', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-calls-'))
    await runSuite({
      root,
      file: 'src/fixtures/suites/unsupported-after-call.ts',
      setupFiles: [
        'src/fixtures/suites/gboard-device.ts',
        'src/fixtures/suites/typing-unsupported-late.ts',
        'src/vitest/setup.ts',
      ],
      testTimeout: 15_000,
      session: {...EN_CONTEXT, out},
    })

    expect(
      readCalls(out).map((call) => ({
        name: call.name,
        outcome: call.outcome,
        state: call.state,
        note: call.note,
        artifacts: call.artifacts.length,
        written: call.artifacts.every((artifact) =>
          existsSync(join(out, artifact)),
        ),
      })),
    ).toEqual([
      {
        name: 'Scenario: An unsupported case raised after the driver recorded the call',
        // The call's own ending, not the `unsupported` line of a case that never reached a device: it
        // keeps the state the driver left it in and the artifacts of the work it did.
        outcome: 'driver fault',
        state: 'faulted',
        note: 'Gboard cannot drive step 1 (type): the keyboard said so after the call',
        artifacts: 2,
        written: true,
      },
    ])
  }, 60_000)
})

describe('verdict.json', () => {
  test('keeps the files of each project and each call of a test apart', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    const exitCode = process.exitCode
    // Two projects run the same test file, so their tests have the same names.
    const project = (name: string) => ({
      test: {
        name,
        root,
        include: ['src/fixtures/suites/verdict-calls.ts'],
        setupFiles: [
          'src/fixtures/suites/gboard-device.ts',
          'src/vitest/setup.ts',
        ],
        testTimeout: 15_000,
        env: {THUMBJAR_SESSION: writeSuiteSession({...EN_CONTEXT, out})},
      },
    })
    const vitest = await startVitest('test', [], {
      root,
      config: false,
      watch: false,
      reporters: [],
      maxWorkers: 1,
      projects: [project('en-editor'), project('en-plain')],
    })
    try {
      await vitest.close()
    } finally {
      vi.unstubAllEnvs()
      process.exitCode = exitCode
    }

    report(out)
    const tests = (
      JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')) as {
        tests: Array<{project: string; name: string; artifacts: string[]}>
      }
    ).tests
      .filter(({name}) => name === 'Scenario: Two calls')
      .map(({project, artifacts}) => ({
        project,
        artifacts,
        written: artifacts.every((artifact) => existsSync(join(out, artifact))),
      }))
      .sort((a, b) => a.project.localeCompare(b.project))
    expect(tests).toEqual(
      ['en-editor', 'en-plain'].map((project) => ({
        project,
        artifacts: [
          `${project}/two-calls/1/two-calls-keyboard.xml`,
          `${project}/two-calls/1/two-calls.json`,
          `${project}/two-calls/2/two-calls-keyboard.xml`,
          `${project}/two-calls/2/two-calls.json`,
        ],
        written: true,
      })),
    )
  }, 60_000)

  test("lists the files every call of a test wrote in this run, and quotes the driver's reason for an outcome the driver decided", async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
    // An earlier run's call of the first test, whose directory no call of this run writes into.
    mkdirSync(join(out, 'en-US/two-calls/1'), {recursive: true})
    writeFileSync(join(out, 'en-US/two-calls/1/two-calls-fail.xml'), '')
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
        session: {...EN_CONTEXT, out},
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({
      result,
      tests: reportedTests(out),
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
          artifacts: [
            'en-US/two-calls/2/two-calls-keyboard.xml',
            'en-US/two-calls/2/two-calls.json',
            'en-US/two-calls/3/two-calls-keyboard.xml',
            'en-US/two-calls/3/two-calls.json',
          ],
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
            'en-US/two-calls-retry/1/two-calls-retry-fail.xml',
            'en-US/two-calls-retry/1/two-calls-retry-keyboard.xml',
            'en-US/two-calls-retry/1/two-calls-retry.json',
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
            'en-US/caught-driver-fault/1/caught-driver-fault-fail.xml',
            'en-US/caught-driver-fault/1/caught-driver-fault-keyboard.xml',
            'en-US/caught-driver-fault/1/caught-driver-fault-retry-fail.xml',
            'en-US/caught-driver-fault/1/caught-driver-fault-retry-keyboard.xml',
          ],
        },
      ],
    })
  }, 60_000)

  test('lists the files every call of a test wrote under the ja-JP keyboard', async () => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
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
        session: {...JA_CONTEXT, out},
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({
      result,
      tests: reportedTests(out),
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
          artifacts: [
            'ja-JP/two-calls/1/two-calls-keyboard.xml',
            'ja-JP/two-calls/1/two-calls.json',
            'ja-JP/two-calls/2/two-calls-keyboard.xml',
            'ja-JP/two-calls/2/two-calls.json',
          ],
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
            'ja-JP/two-calls-retry/1/two-calls-retry-fail.xml',
            'ja-JP/two-calls-retry/1/two-calls-retry-keyboard.xml',
            'ja-JP/two-calls-retry/1/two-calls-retry.json',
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
            'ja-JP/caught-driver-fault/1/caught-driver-fault-fail.xml',
            'ja-JP/caught-driver-fault/1/caught-driver-fault-keyboard.xml',
            'ja-JP/caught-driver-fault/1/caught-driver-fault-retry-fail.xml',
            'ja-JP/caught-driver-fault/1/caught-driver-fault-retry-keyboard.xml',
          ],
        },
      ],
    })
  }, 60_000)
})
