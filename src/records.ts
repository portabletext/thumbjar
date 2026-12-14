// What a run leaves behind as it happens: one record per device call. `verdict.json` and the job summary
// are built from these, so what a run reports comes from the calls rather than from one runner's own
// result objects.

import type {PageEvent, StepRecord} from './steps.ts'

/**
 * How a device call settled. `src/driver.ts` says when the driver reaches each; a call that never reached
 * the driver, because the keyboard cannot drive one of its steps, has no state and is `unsupported`.
 */
export type CallState =
  | 'driving'
  | 'complete'
  | 'faulted'
  | 'aborted'
  | 'page-exception'
  | 'inconclusive'
  | 'device-offline'

/** The keys one step of a call's last attempt sent and the events the page recorded during it. */
export type CallTaps = Array<{
  keys: string[]
  events: Array<{type: string; inputType?: string; data?: string}>
}>

/**
 * One device call, written once it settles. Every reader of `calls.jsonl` alone can tell what the call
 * typed on and how it ended from `outcome` and `note`; the fields below them are the driver's own, which
 * `verdict.json` and the job summary are built from.
 */
export type CallRecord = {
  version: 1
  /** A new value for each call, which a test record names to claim the calls that were made for it. */
  id: string
  /** The call's name: the test's own name under a runner, else the one `openJar` was given. */
  name: string
  /** The call's artifact directory, relative to the out directory, for a call that claimed one. */
  directory?: string
  /** When the call was made and when it settled, in epoch milliseconds. */
  started: number
  ended: number
  platform: 'android' | 'ios'
  /** The keyboard the call typed on, and its layout where the platform has one. */
  keyboard: string
  layout?: string
  /**
   * How the call ended, in one word: `passed` for a call that returned what the page recorded, `failed`
   * when the page threw while the driver typed, `unsupported` for a case the keyboard cannot drive, which
   * never touched the device, and `driver fault` for everything else, which says nothing about the page.
   */
  outcome: 'passed' | 'failed' | 'unsupported' | 'driver fault'
  /** Why it ended so, for an outcome other than `passed`: the note, the page's exception or the reason. */
  note?: string
  /** The driver's own state, absent for an `unsupported` call, which never reached the driver. */
  state?: CallState
  /** Whether the test the call was made for is marked `test.fails`. */
  fails?: true
  /** Why an `inconclusive` or `device-offline` call ended there. */
  reason?: string
  /** The page's exception, for a `page-exception` call. */
  pageException?: string
  /** The message of the error the call threw, or of the reason its test's timeout aborted with. */
  fault?: string
  /** Classified mistaps for which the call began its one retry. */
  mistapRetries?: number
  /** Whether `adb get-state` answered `device` after a timeout, or was stopped or skipped. */
  deviceAnswered?: true
  deviceUnconfirmed?: true
  taps?: CallTaps
  /** The first step of the call's last attempt that did not end `done`. `index` counts from 0. */
  firstDivergingStep?: {
    index: number
    type: StepRecord['type']
    status: StepRecord['status']
    reason?: string
    keys: string[]
    events: PageEvent[]
    textAfter: string | null
  }
  /** The files the call wrote, relative to the out directory, sorted. */
  artifacts: string[]
}
