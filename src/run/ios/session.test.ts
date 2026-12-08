import {describe, expect, test} from 'vitest'
import {noSessionOpened} from './session.ts'

/** A verdict with `tests`, as `src/vitest/verdict.ts` writes it after an iOS test file. */
const verdict = (tests: unknown[]) => ({version: 1, thumbjar: '1.2.1', tests})

const faulted = (reason: string, taps?: {keys: number; events: number}[]) => ({
  project: 'ios-ja-JP',
  platform: 'ios',
  file: 'tests/ja-JP.test.ts',
  name: 'Scenario: kyou converts',
  outcome: 'driver fault',
  reason,
  ...(taps === undefined ? {} : {taps}),
  artifacts: [],
})

const WDA_FAILED =
  'Error: Unable to launch WebDriverAgent because of xcodebuild failure: xcodebuild failed with code 65'

const GLOBE_MISSING =
  'Error: element ("-ios predicate string:… name ==[c] "Next keyboard"") still not existing after 5000ms'

/** Appium's log of a `POST /session` it never answered: the client gave up while WebDriverAgent was launching. */
const NO_SESSION = `2026-12-08 23:08:36:243 [HTTP] <-- GET /status 200 3 ms - 110
2026-12-08 23:08:38:358 [HTTP] --> POST /session {"capabilities":{}}
2026-12-08 23:18:27:889 [d1e1bd46][XCUITestDriver@4a54] connect ECONNREFUSED 127.0.0.1:8100
2026-12-08 23:18:41:751 [HTTP] <-- POST /session - - ms - -
`

/** Appium's log of a session it opened, after which the driver faulted on the keyboard. */
const SESSION = `2026-12-08 23:17:51:045 [HTTP] <-- GET /status 200 9 ms - 110
2026-12-08 23:17:53:938 [HTTP] --> POST /session {"capabilities":{}}
2026-12-08 23:19:10:512 [HTTP] <-- POST /session 200 76505 ms - 565
2026-12-08 23:19:13:410 [HTTP] <-- POST /session/095cb5f9/appium/settings 200 1664 ms - 14
`

describe(noSessionOpened.name, () => {
  test('finds a test stage whose Appium answered no `POST /session`, as a WebDriverAgent that never launched leaves', () => {
    expect(noSessionOpened(verdict([faulted(WDA_FAILED)]), NO_SESSION)).toEqual(
      true,
    )
  })

  test('leaves a test stage whose Appium opened a session, however early the driver then faulted', () => {
    expect([
      // The driver faulted tapping the globe key, before any step, so it recorded no taps at all.
      noSessionOpened(verdict([faulted(GLOBE_MISSING, [])]), SESSION),
      noSessionOpened(verdict([faulted(GLOBE_MISSING)]), SESSION),
      noSessionOpened(
        verdict([faulted(GLOBE_MISSING, [{keys: 0, events: 0}])]),
        SESSION,
      ),
    ]).toEqual([false, false, false])
  })

  test('leaves a stage run against an Appium of the developer’s own, which logs nothing here, since the run has no record either way', () => {
    expect(noSessionOpened(verdict([faulted(WDA_FAILED)]), undefined)).toEqual(
      false,
    )
  })

  test('leaves a test stage where a test reached the page, whatever Appium logged', () => {
    expect([
      noSessionOpened(
        verdict([{...faulted(''), outcome: 'failed'}]),
        NO_SESSION,
      ),
      noSessionOpened(
        verdict([faulted(WDA_FAILED), {...faulted(''), outcome: 'passed'}]),
        NO_SESSION,
      ),
      noSessionOpened(
        verdict([{...faulted(''), outcome: 'inconclusive'}]),
        NO_SESSION,
      ),
    ]).toEqual([false, false, false])
  })

  test('leaves a run that has no verdict, or one with no tests: Vitest failed before any test, which a fresh simulator would not fix', () => {
    expect([
      noSessionOpened(undefined, NO_SESSION),
      noSessionOpened(verdict([]), NO_SESSION),
      noSessionOpened('not a verdict', NO_SESSION),
    ]).toEqual([false, false, false])
  })
})
