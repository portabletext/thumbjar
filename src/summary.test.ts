import {describe, expect, test} from 'vitest'
import {summaryLines, tapsBlock, testOutcome} from './summary.ts'

const taps = [
  {
    keys: ['k', 'y', 'o', 'u', 'Space'],
    events: [
      {type: 'compositionstart'},
      {type: 'beforeinput', inputType: 'insertCompositionText', data: 'K'},
      {type: 'compositionend', data: 'Kyou'},
    ],
  },
  {
    keys: ['Enter'],
    events: [
      {type: 'beforeinput', inputType: 'insertLineBreak'},
      {type: 'input', inputType: 'insertLineBreak'},
    ],
  },
]

describe(tapsBlock.name, () => {
  test('prints the keys sent and the page events of each step', () => {
    expect(tapsBlock('Scenario: kyou', taps)).toEqual(
      [
        'Taps sent and page events for "Scenario: kyou":',
        '  step 1: sent k y o u Space',
        '          page compositionstart, beforeinput insertCompositionText "K", compositionend "Kyou"',
        '  step 2: sent Enter',
        '          page beforeinput insertLineBreak, input insertLineBreak',
      ].join('\n'),
    )
  })

  test('prints the key of a keydown and keyup', () => {
    expect(
      tapsBlock('t', [
        {
          keys: ['Return'],
          events: [
            {type: 'keydown', key: 'Enter'},
            {type: 'beforeinput', inputType: 'insertParagraph'},
            {type: 'keyup', key: 'Enter'},
          ],
        },
      ]),
    ).toEqual(
      [
        'Taps sent and page events for "t":',
        '  step 1: sent Return',
        '          page keydown Enter, beforeinput insertParagraph, keyup Enter',
      ].join('\n'),
    )
  })

  test('a step with no keys or no events says so', () => {
    expect(tapsBlock('t', [{keys: [], events: []}])).toEqual(
      [
        'Taps sent and page events for "t":',
        '  step 1: sent (none)',
        '          page (none)',
      ].join('\n'),
    )
  })
})

describe(summaryLines.name, () => {
  test('escapes a backslash before a pipe in table cells', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [{name: 'foo\\|bar', outcome: 'failed', errorMessage: 'bad \\| value'}],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 1 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo\\\\\\|bar | failed |  | bad \\\\\\| value |\n\n',
    )
  })

  test('strips ANSI escape codes from a failure message', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo',
            outcome: 'failed',
            errorMessage: '\u001b[31massertion failed\u001b[39m\nstack detail',
          },
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 1 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | failed |  | assertion failed |\n\n',
    )
  })

  test('prints a page exception when a failed test has no error', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo',
            outcome: 'failed',
            pageException: 'page threw',
            reason: 'driver reason',
          },
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 1 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | failed |  | page threw |\n\n',
    )
  })

  test('carries the taps of a failed test only', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {name: 'passes', outcome: 'passed'},
          {name: 'fails', outcome: 'failed', taps},
        ],
        [],
      ),
    ).toEqual(
      [
        '`a.test.ts`: 1 passed, 1 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n',
        '| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | passes | passed |  |  |\n| 2 | fails | failed |  |  |\n',
        `${tapsBlock('fails', taps)}\n`,
        '',
      ].join('\n'),
    )
  })

  test('prints every mistap retry and its test name under either driver', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [],
        [
          {name: 'symbol', mistapRetries: 1},
          {name: 'digit', mistapRetries: 1},
          {name: 'symbol', mistapRetries: 1},
        ],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n\n3 mistap retries ("symbol": 2, "digit": 1)\n\n',
    )
  })

  test('prints what an Android run ran on under the table, leaving the fingerprint to verdict.json', () => {
    expect(
      summaryLines('a.test.ts', [{name: 'foo', outcome: 'passed'}], [], {
        platform: 'android',
        ranOn: {
          os: 'Android 16 (API 36)',
          build:
            'google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.D1/13818094:user/release-keys',
          model: 'sdk_gphone64_x86_64',
          keyboard: '15.1.08.726012951-preload-x86_64',
          browser: '133.0.6943.137',
          imageTag: 'google_apis_playstore',
          imageRevision: '7',
        },
      }),
    ).toEqual(
      '`a.test.ts`: 1 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | passed |  |  |\n\nRan on: Android 16 (API 36), sdk_gphone64_x86_64, google_apis_playstore revision 7, Gboard 15.1.08.726012951-preload-x86_64, Chrome 133.0.6943.137\n\n',
    )
  })

  test('prints what an iOS run ran on, its build beside the runtime and its keyboards left to verdict.json', () => {
    expect(
      summaryLines('a.test.ts', [{name: 'foo', outcome: 'passed'}], [], {
        platform: 'ios',
        ranOn: {
          os: 'iOS 26.2',
          build: '23C54',
          model: 'iPhone 17',
          keyboard: 'en_US@sw=QWERTY;hw=Automatic',
          appium: '4.0.0',
          driver: '13.1.3',
        },
      }),
    ).toEqual(
      '`a.test.ts`: 1 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | passed |  |  |\n\nRan on: iOS 26.2 (23C54), iPhone 17, Appium 4.0.0, XCUITest 13.1.3\n\n',
    )
  })

  test('prints no Ran on line when nothing was read, or nothing the line shows', () => {
    const plain =
      '`a.test.ts`: 1 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | passed |  |  |\n\n'
    expect({
      none: summaryLines('a.test.ts', [{name: 'foo', outcome: 'passed'}], []),
      keyboardsOnly: summaryLines(
        'a.test.ts',
        [{name: 'foo', outcome: 'passed'}],
        [],
        {platform: 'ios', ranOn: {keyboard: 'en_US@sw=QWERTY;hw=Automatic'}},
      ),
    }).toEqual({none: plain, keyboardsOnly: plain})
  })

  test('prints the duration of a passed test in seconds', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [{name: 'foo', outcome: 'passed', duration: 23400}],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 1 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | passed | 23.4 s |  |\n\n',
    )
  })

  test('prints the first line of a failure message', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo',
            outcome: 'failed',
            errorMessage: 'assertion failed\nstack detail',
          },
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 1 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | failed |  | assertion failed |\n\n',
    )
  })

  test('leaves the Failure column empty for an expected failure', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo',
            outcome: 'expected failure',
            errorMessage: 'expected error',
          },
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 0 failed, 1 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | expected failure |  |  |\n\n',
    )
  })

  test("prints the driver's reason for a device offline test without an error", () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo',
            outcome: 'device offline',
            reason: 'adb lost the device',
          },
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 0 failed, 0 expected failure, 0 inconclusive, 1 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | device offline |  | adb lost the device |\n\n',
    )
  })

  test('prints a test that did not run as not run, without a duration', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [{name: 'foo', outcome: undefined, duration: 123}],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | not run |  |  |\n\n',
    )
  })

  test('numbers two tests with the same name apart', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {name: 'foo', outcome: 'passed'},
          {name: 'foo', outcome: 'passed'},
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 2 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | passed |  |  |\n| 2 | foo | passed |  |  |\n\n',
    )
  })

  test('escapes pipes and replaces newlines and backticks in table cells', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo|\n`bar`',
            outcome: 'failed',
            errorMessage: 'bad | `value`\nmore',
          },
        ],
        [],
      ),
    ).toEqual(
      "`a.test.ts`: 0 passed, 1 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo\\| 'bar' | failed |  | bad \\| 'value' |\n\n",
    )
  })

  test('cuts a failure message to 200 characters', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo',
            outcome: 'failed',
            errorMessage:
              'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          },
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 1 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | failed |  | aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa… |\n\n',
    )
  })

  test('prints a full test name with nested suites', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [{name: 'foo > bar > baz', outcome: 'passed'}],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 1 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo > bar > baz | passed |  |  |\n\n',
    )
  })

  test("prints the test's error instead of the driver's reason", () => {
    expect(
      summaryLines(
        'a.test.ts',
        [
          {
            name: 'foo',
            outcome: 'inconclusive',
            errorMessage: 'first error',
            pageException: 'page threw',
            reason: 'driver reason',
          },
        ],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 0 failed, 0 expected failure, 1 inconclusive, 0 device offline, 0 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | inconclusive |  | first error |\n\n',
    )
  })

  test('prints a driver fault reason', () => {
    expect(
      summaryLines(
        'a.test.ts',
        [{name: 'foo', outcome: 'driver fault', reason: 'driver stopped'}],
        [],
      ),
    ).toEqual(
      '`a.test.ts`: 0 passed, 0 failed, 0 expected failure, 0 inconclusive, 0 device offline, 1 driver fault\n\n| # | Test | Outcome | Duration | Failure |\n| --- | --- | --- | --- | --- |\n| 1 | foo | driver fault |  | driver stopped |\n\n',
    )
  })
})

describe(testOutcome.name, () => {
  test('fails a test whose last call ended as a mistake in the case, under `test.fails` too', () => {
    expect([
      testOutcome({passed: false, fails: false, state: 'case-mistake'}),
      testOutcome({passed: true, fails: false, state: 'case-mistake'}),
      testOutcome({passed: false, fails: true, state: 'case-mistake'}),
      testOutcome({passed: true, fails: true, state: 'case-mistake'}),
    ]).toEqual(['failed', 'failed', 'failed', 'failed'])
  })
})
