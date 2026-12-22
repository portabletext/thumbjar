// A device test file's lines in the job summary, which go to `GITHUB_STEP_SUMMARY` when a run has one.
// Nothing here is Vitest's: the caller hands it a test's name, duration, outcome and why.

import {stripVTControlCharacters} from 'node:util'
import {
  isCompositionFailure,
  type CallRecord,
  type CallState,
  type CallTaps,
} from './records.ts'
import type {RanOn} from './verdict.ts'

export const OUTCOMES = [
  'passed',
  'failed',
  'expected failure',
  'inconclusive',
  'device offline',
  'driver fault',
] as const

export type Outcome = (typeof OUTCOMES)[number]

/** What the notes under a file's table read from every call of the run, named as `calls.jsonl` names them. */
export type SummaryCall = Pick<
  CallRecord,
  'name' | 'mistapRetries' | 'deviceAnswered' | 'deviceUnconfirmed'
>

/**
 * The line under a file's summary line when a failure was not counted as device offline because the one
 * `adb get-state` after it answered `device`. That read can come after the device was already back.
 */
const DEVICE_ANSWERED_NOTE =
  'Not counted as device offline: adb could still reach the device right after the failure. A device that dropped off and came back before that check is missed, so the device offline count can be too low.'

/**
 * The line under a file's summary line when a failure was not counted as device offline because the one
 * `adb get-state` after it was stopped or skipped, so it never showed whether adb still reached the device.
 */
const DEVICE_UNCONFIRMED_NOTE =
  'Could not check whether the device was reachable, so the device offline count can be too low.'

/**
 * A test's outcome from its final result and the driver call that decides it, usually the last it made. An
 * inconclusive call, a lost device and a driver fault are counted apart from a failure, since none says
 * anything about the page. A page exception or composition failure fails the test, unless the
 * test declared it and it matched. A call that ended as a mistake in the case fails it too, also under
 * `test.fails`, where a rejection is otherwise the expected failure.
 */
export function testOutcome({
  passed,
  fails,
  state,
  accepted = false,
}: {
  passed: boolean
  /** Whether the test is marked `test.fails`. */
  fails: boolean
  /** The state of the driver call that decides the test, usually the last one it made. */
  state: CallState | undefined
  /** Whether that call's failure is the one the test declared, and matched. */
  accepted?: boolean
}): Outcome {
  if (state === 'inconclusive') {
    return 'inconclusive'
  }
  if (state === 'device-offline') {
    return 'device offline'
  }
  if (state === 'faulted' || state === 'aborted' || state === 'driving') {
    // A call that timed out or never cleaned up failed no assertion either.
    return 'driver fault'
  }
  if (
    !passed ||
    state === 'case-mistake' ||
    ((state === 'page-exception' || isCompositionFailure(state)) && !accepted)
  ) {
    return 'failed'
  }
  return fails ? 'expected failure' : 'passed'
}

/**
 * The keys the driver sent and the events the page recorded, one pair of lines per step, for a failed
 * test, so a key that never reached the page shows beside the events that did.
 */
export function tapsBlock(testName: string, taps: CallTaps): string {
  const steps = taps.flatMap((step, index) => {
    const label = `step ${index + 1}: `
    const events = step.events.map((event) =>
      [
        event.type,
        event.key,
        event.inputType,
        event.data === undefined || event.data === null
          ? undefined
          : JSON.stringify(event.data),
      ]
        .filter((part) => part !== undefined && part !== null)
        .join(' '),
    )
    return [
      `  ${label}sent ${step.keys.length > 0 ? step.keys.join(' ') : '(none)'}`,
      `  ${' '.repeat(label.length)}page ${events.length > 0 ? events.join(', ') : '(none)'}`,
    ]
  })
  return [`Taps sent and page events for "${testName}":`, ...steps].join('\n')
}

/**
 * How many tests of `file` ended in each outcome, a table row per test, then each note whose condition
 * one of `calls` meets, the mistap retries among them, and the taps of each failed test.
 * A test that did not run has no `outcome`, unless its declaration was refused: that is `failed`.
 */
export function summaryLines(
  file: string,
  tests: Array<{
    name: string
    /** In milliseconds. */
    duration?: number | undefined
    /** Why the failure the test declared was not met, preferred over everything else for a failed test. */
    diagnostic?: string | undefined
    /**
     * The test's first error, preferred over `pageException` and `reason` in the Failure column. Absent when a
     * call that ended as a mistake in the case decides the test: its `reason` is shown, not an error the test
     * raised after catching it.
     */
    errorMessage?: string | undefined
    /**
     * The exception from the test's last driver call, preferred over `reason`. An expected failure on the
     * exception the test declared shows it too.
     */
    pageException?: string | undefined
    /** Why the deciding call ended inconclusive, offline, faulted, as a mistake in the case or with a composition failure. */
    reason?: string | undefined
    outcome: Outcome | undefined
    /** The taps of a failed test, printed after the table and notes. */
    taps?: CallTaps | undefined
    /** The name that heads the taps block, the test's own name without its suites. `name` when not given. */
    tapsName?: string
  }>,
  calls: SummaryCall[],
  /** What the run ran on and on which platform, a line under the table. */
  ranOn?: {platform: CallRecord['platform']; ranOn: RanOn},
): string {
  const counts = OUTCOMES.map(
    (outcome) =>
      `${tests.filter((test) => test.outcome === outcome).length} ${outcome}`,
  )
  const table = [
    '| # | Test | Outcome | Duration | Failure |',
    '| --- | --- | --- | --- | --- |',
    ...tests.map((test, index) => {
      const failure =
        test.outcome === 'failed' ||
        test.outcome === 'inconclusive' ||
        test.outcome === 'device offline' ||
        test.outcome === 'driver fault' ||
        test.outcome === 'expected failure'
          ? (stripVTControlCharacters(
              (test.outcome === 'expected failure'
                ? (test.pageException ?? test.reason)
                : ((test.outcome === 'failed' ? test.diagnostic : undefined) ??
                  test.errorMessage ??
                  test.pageException ??
                  test.reason)) ?? '',
            ).split(/\r\n|[\n\r\u2028\u2029]/)[0] ?? '')
          : ''
      return `| ${[
        String(index + 1),
        test.name,
        test.outcome ?? 'not run',
        test.outcome !== undefined && test.duration !== undefined
          ? `${(test.duration / 1000).toFixed(1)} s`
          : '',
        failure.length > 200 ? `${failure.slice(0, 199)}…` : failure,
      ]
        .map(tableCell)
        .join(' | ')} |`
    }),
  ].join('\n')
  const mistaps = new Map<string, number>()
  for (const call of calls) {
    if (call.mistapRetries) {
      mistaps.set(call.name, (mistaps.get(call.name) ?? 0) + call.mistapRetries)
    }
  }
  const retryCount = [...mistaps.values()].reduce(
    (total, count) => total + count,
    0,
  )
  const notes = [
    ...(retryCount > 0
      ? [
          `${retryCount} mistap retries (${[...mistaps].map(([name, count]) => `"${name}": ${count}`).join(', ')})`,
        ]
      : []),
    ...(calls.some((call) => call.deviceAnswered)
      ? [DEVICE_ANSWERED_NOTE]
      : []),
    ...(calls.some((call) => call.deviceUnconfirmed)
      ? [DEVICE_UNCONFIRMED_NOTE]
      : []),
  ]
  const ranOnLine =
    ranOn === undefined ? undefined : ranOnText(ranOn.platform, ranOn.ranOn)
  return [
    `\`${file}\`: ${counts.join(', ')}`,
    table,
    ...(ranOnLine === undefined ? [] : [`Ran on: ${ranOnLine}`]),
    ...notes,
    ...tests.flatMap((test) =>
      test.taps === undefined
        ? []
        : [tapsBlock(test.tapsName ?? test.name, test.taps)],
    ),
  ]
    .map((line) => `${line}\n`)
    .concat('')
    .join('\n')
}

/**
 * `ranOn` as the summary's one line: `Android 16 (API 36), sdk_gphone64_x86_64, google_apis_playstore revision 9,
 * Gboard 15.1.08, Chrome 141.0.7390.122` or `iOS 26.2 (23C54), iPhone 17 Pro, Appium 4.0.0, XCUITest 13.1.3`. The
 * fingerprint and the iOS keyboards stay in `verdict.json`, being too long for the line.
 */
function ranOnText(
  platform: CallRecord['platform'],
  ranOn: RanOn,
): string | undefined {
  const image =
    ranOn.imageTag === undefined
      ? ranOn.imageRevision === undefined
        ? undefined
        : `system image revision ${ranOn.imageRevision}`
      : `${ranOn.imageTag}${ranOn.imageRevision === undefined ? '' : ` revision ${ranOn.imageRevision}`}`
  const parts = [
    ranOn.os === undefined
      ? undefined
      : platform === 'ios' && ranOn.build !== undefined
        ? `${ranOn.os} (${ranOn.build})`
        : ranOn.os,
    ranOn.model,
    image,
    platform === 'android' && ranOn.keyboard !== undefined
      ? `Gboard ${ranOn.keyboard}`
      : undefined,
    ranOn.browser === undefined ? undefined : `Chrome ${ranOn.browser}`,
    ranOn.appium === undefined ? undefined : `Appium ${ranOn.appium}`,
    ranOn.driver === undefined ? undefined : `XCUITest ${ranOn.driver}`,
  ].filter((part) => part !== undefined)
  return parts.length > 0 ? tableCell(parts.join(', ')) : undefined
}

function tableCell(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replaceAll('`', "'")
}
