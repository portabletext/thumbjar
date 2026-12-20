// What `thumbjar run` does differently per platform. The stages themselves, the out directory, the deadline, the
// stop, the terminal's account and the retry loop are in run.ts and are the same for both.

import type {ChildProcess} from 'node:child_process'
import type {execute} from '../process.ts'
import type {RanOn} from '../verdict.ts'

/** The device `thumbjar run` runs on, which its backend chooses. */
export type Device = {
  /** Lines for `phases.log` about the choice. */
  notes: string[]
  /** Why there is no device to run on, before anything was booted. */
  error?: string
  /** The `adb` an Android device was chosen with, which the run's stages call too, or none for the one on PATH. */
  adb?: string
  /** Whether `start` boots the device, so its boot time is known only after it. */
  boots: boolean
  /**
   * Whether the device was already running and prepared, so an earlier run may have prepared it long ago: an
   * Android emulator of the `thumbjar` AVD, or a booted simulator that already holds the run's keyboards.
   */
  reused: boolean
  /**
   * Boots the device when `boots`, writing its output to the out directory, and resolves once it has finished
   * booting with what the later stages need. Rejects with a {@link DeviceError} when it cannot. Without `boots`
   * it resolves at once with the device as it is.
   */
  start: (
    out: string,
    signal: AbortSignal,
    note: (line: string) => void,
  ) => Promise<Started>
  /**
   * Closes the device `start` booted, if any, and resolves once it is gone, with the line to log. `closed` is
   * `false` only when a process this run spawned is still running. A device this run did not boot is never touched.
   */
  close: () => Promise<{closed: boolean; line: string} | undefined>
}

/** What a started device tells the stages that follow it. */
export type Started = {
  /**
   * What every later stage gets in its environment, so each talks to this device: `ANDROID_SERIAL` on Android,
   * `THUMBJAR_IOS_UDID` and `THUMBJAR_IOS_VERSION` on iOS.
   */
  env?: Record<string, string>
  /** When the device came online, in epoch seconds, for a device this run booted. */
  booted?: number
}

export class DeviceError extends Error {}

/** How a backend's preparation of the device ended. */
export type Prepared = {
  /** `0` when the device is ready to type; any other status fails the run. */
  status: number
  /** Why it failed, as the `PREP FAILED: ` line it logged, when it named one. */
  failure?: string
  /** The lines it adds to `timing.txt` after a failure, which {@link Backend.retryAfter} then reads. */
  timing?: string[]
  /** What the prepared device runs, as far as it could be read, which every verdict entry of the run carries. */
  ranOn?: RanOn
}

/** What a stage of the run gets: where it writes, what it prepares for, and how it says what it is doing. */
export type StageContext = {
  /** The out directory of this run, which every file the stage writes goes in. */
  out: string
  /** The run's keyboard tag, and its layout where the platform has one. */
  keyboard: string
  layout?: string
  /** The URL every call opens, which the run already serves. */
  pageUrl: string
  /** When the device came online, in epoch seconds. */
  booted: number
  /** Whether the device was already running and prepared. */
  reused: boolean
  /** The environment the stage's children get, the started device's own entries among them. */
  env: NodeJS.ProcessEnv
  /** The run's stop: a stage that outlives it is cut off. */
  signal: AbortSignal
  /** Runs a child in the run's environment. */
  execute: typeof execute
  /**
   * Where the stage's own output goes: the two streams, or `prepare.log` while a person is watching a terminal,
   * which the run prints in full when the stage fails.
   */
  output: (chunk: Buffer) => void
  errors: (chunk: Buffer) => void
  /** One PHASE line. It rejects once the run was stopped, so a stage never logs past its own end. */
  log: (message: string, options?: {quiet: true}) => Promise<void>
  /** One line of `timing.txt`. */
  timing: (line: string) => void
  /**
   * Hands the run a child that runs beside its stages, which it stops however the run ends, and answers whether it
   * has exited since. The child must be detached, so it leads its own process group and the stop reaches its
   * children too.
   */
  keep: (child: ChildProcess) => {exited: boolean}
}

/** What one platform does at the points the run's shared stages differ. */
export type Backend = {
  /** Picks the device to run on. With `boot` it may boot one, which the run then closes. */
  choose: (options: {
    boot: boolean
    form?: 'phone' | 'tablet'
    signal: AbortSignal
    /** The run's keyboard tag, which decides what the device has to come up with. */
    keyboard: string
    /** Runs a child in the run's environment, as every stage after the choice does. */
    execute: typeof execute
  }) => Promise<Device>
  /** Makes the chosen device ready to type the run's keyboard into the served page. */
  prepare: (context: StageContext) => Promise<Prepared>
  /** Starts recording the device's log for `seconds`, the run's own deadline, where the platform has one. */
  record?: (context: StageContext, seconds: number) => void
  /**
   * Whether the device is still there after a stage failed, as the words after `device check: ` in `phases.log`,
   * and whether that verdict explains nothing, so a terminal is not shown it. It writes the run's `CHECKED` line
   * to `timing.txt` itself, which {@link Backend.retryAfter} then reads.
   */
  check: (context: StageContext) => Promise<{text: string; ok: boolean}>
  /**
   * The diagnostics the out directory gets after the command, under the deadline `signal` carries. `tests` is the
   * status the command exited with, so a backend can tell a page result from infrastructure in what it left behind.
   */
  diagnostics: (
    context: StageContext,
    signal: AbortSignal,
    tests: number,
  ) => Promise<void>
  /** Whether to run once more after a failed first run, from its `timing.txt`. */
  retryAfter: (timing: string) => {retry: false} | {retry: true; line: string}
}
