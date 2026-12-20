import {describe, expect, test} from 'vitest'
import {
  RECORD_VERSION,
  type CallRecord,
  type TestRecord,
} from '../../records.ts'
import {noSessionOpened} from './session.ts'

/** A call that ended on a driver fault, as `calls.jsonl` holds one from an iOS test file. */
const faulted = (
  note: string,
  taps?: Array<{keys: string[]; events: never[]}>,
): CallRecord => ({
  version: RECORD_VERSION,
  id: `call-${note.length}`,
  name: 'Scenario: kyou converts',
  started: 1,
  ended: 2,
  platform: 'ios',
  keyboard: 'ja-JP',
  outcome: 'driver fault',
  note,
  state: 'faulted',
  reason: note,
  ...(taps === undefined ? {} : {taps}),
  artifacts: [],
})

/** A test of the run, as a runner's adapter wrote it, naming the calls it made. */
const ranTest = (fields: Partial<TestRecord> = {}): TestRecord => ({
  version: RECORD_VERSION,
  project: 'ios-ja-JP',
  platform: 'ios',
  file: 'tests/ja-JP.test.ts',
  root: '/project/',
  name: 'Scenario: kyou converts',
  state: 'failed',
  calls: [],
  ...fields,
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
    expect(noSessionOpened([faulted(WDA_FAILED)], NO_SESSION)).toEqual(true)
  })

  test('leaves a test stage whose Appium opened a session, however early the driver then faulted', () => {
    expect([
      // The driver faulted tapping the globe key, before any step, so it recorded no taps at all.
      noSessionOpened([faulted(GLOBE_MISSING, [])], SESSION),
      noSessionOpened([faulted(GLOBE_MISSING)], SESSION),
      noSessionOpened(
        [faulted(GLOBE_MISSING, [{keys: [], events: []}])],
        SESSION,
      ),
    ]).toEqual([false, false, false])
  })

  test('leaves a stage run against an Appium of the developer’s own, which logs nothing here, since the run has no record either way', () => {
    expect(noSessionOpened([faulted(WDA_FAILED)], undefined)).toEqual(false)
  })

  test('leaves a test stage where a call reached the page, whatever Appium logged', () => {
    expect([
      noSessionOpened(
        [{...faulted(''), outcome: 'failed', state: 'page-exception'}],
        NO_SESSION,
      ),
      noSessionOpened(
        [
          faulted(WDA_FAILED),
          {...faulted(''), outcome: 'passed', state: 'complete'},
        ],
        NO_SESSION,
      ),
      // A call that typed and then ended inconclusive reached the device, so a session opened for it.
      noSessionOpened(
        [{...faulted(''), state: 'inconclusive', outcome: 'driver fault'}],
        NO_SESSION,
      ),
      // So did one the device was lost under.
      noSessionOpened(
        [{...faulted(''), state: 'device-offline', outcome: 'driver fault'}],
        NO_SESSION,
      ),
    ]).toEqual([false, false, false, false])
  })

  test('leaves a run with no calls: the command failed before it typed, which a fresh simulator would not fix', () => {
    expect(noSessionOpened([], NO_SESSION)).toEqual(false)
  })

  describe('a run whose adapter wrote its tests, where every test is what the released rule read', () => {
    test('leaves a run holding a test that ran nothing beside one faulting call, as a skipped test did before', () => {
      const session = faulted(WDA_FAILED)

      expect(
        noSessionOpened([session], NO_SESSION, [
          ranTest({name: 'Scenario: kyou converts', calls: [session.id]}),
          // Skipped, so it has no outcome, and an entry without one was never a driver fault.
          ranTest({name: 'Scenario: Skipped', state: 'not run'}),
        ]),
      ).toEqual(false)
    })

    test('leaves a run holding a test that passed without a device call, which a fresh simulator would not change', () => {
      const session = faulted(WDA_FAILED)

      expect(
        noSessionOpened([session], NO_SESSION, [
          ranTest({name: 'Scenario: kyou converts', calls: [session.id]}),
          ranTest({name: 'Scenario: No device work', state: 'passed'}),
        ]),
      ).toEqual(false)
    })

    test('finds a run whose every test ended on the driver fault of its last call', () => {
      const first = {...faulted(WDA_FAILED), id: 'call-a'}
      const second = {...faulted(WDA_FAILED), id: 'call-b'}

      expect(
        noSessionOpened([first, second], NO_SESSION, [
          ranTest({name: 'Scenario: kyou converts', calls: [first.id]}),
          ranTest({name: 'Scenario: kyou again', calls: [second.id]}),
        ]),
      ).toEqual(true)
    })

    test('leaves a run whose adapter wrote no tests at all: no test of it ever ran', () => {
      expect(noSessionOpened([faulted(WDA_FAILED)], NO_SESSION, [])).toEqual(
        false,
      )
    })
  })

  test('leaves a test that caught a mistake in the case before a call that faulted, since a session opened for the mistake', () => {
    const mistake: CallRecord = {
      ...faulted('text is selected'),
      id: 'mistake',
      outcome: 'failed',
      state: 'case-mistake',
    }
    expect(
      noSessionOpened([mistake, faulted(WDA_FAILED)], NO_SESSION, [
        ranTest({calls: ['mistake', faulted(WDA_FAILED).id]}),
      ]),
    ).toEqual(false)
  })
})
