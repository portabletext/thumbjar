import {fileURLToPath} from 'node:url'
import type {TestProjectInlineConfiguration} from 'vitest/config'
import {DEVICE_TEST_TIMEOUT_SECONDS} from '../device/budget.ts'

const IOS_TEST_TIMEOUT_SECONDS = 1200

export {
  countDeviceTests,
  deviceTestFileSeconds,
  EMULATOR_BOOT_SECONDS,
  FETCH_U2_JAR_WORST_SECONDS,
  prepWorstSeconds,
  runStepWorstSeconds,
} from '../device/budget.ts'

declare module 'vitest' {
  /**
   * Device project metadata supplied by `deviceProject`.
   *
   * @public
   */
  export interface ProvidedContext {
    thumbjar?: {
      version: 2
      device: 'android' | 'ios'
      keyboard: 'ja' | 'en'
      page: string
    }
    /** The project's `out` directory, which the global setup provides. */
    thumbjarOutDir?: string
  }
}

/**
 * Options of `deviceProject`.
 *
 * @public
 */
export type DeviceProjectOptions = {
  /** The keyboard backend. Defaults to `android`. */
  device?: 'android' | 'ios'
  /** `ja` switches Gboard to its Japanese QWERTY layout first, `en` leaves it on English. */
  keyboard: 'ja' | 'en'
  /**
   * The built page, relative to the config's root. thumbjar serves its directory and opens this file.
   * Global setup fetches it before any test runs.
   */
  page: string
  /** The device test files. */
  include: string[]
  /** More setup files, run after thumbjar's own. */
  setupFiles?: string[]
}

/**
 * A Vitest project that types on one device (`android` by default, or the iOS Simulator): Node environment, one file at a
 * time, no Vitest retry (on Android `runOnDevice` retries eligible driver faults once; on iOS it makes one attempt), and a test timeout that
 * covers the driver's worst case.
 *
 * Global setup fails the run before any test when the page does not answer, or on Android when `adb` has no device.
 * The iOS backend uses a local Appium XCUITest server on port 4723 and makes one attempt, without a retry.
 * A setup file fails a test file in which an adb process outlived SIGKILL or the page threw while the
 * driver typed, or whose `test.fails` test ended inconclusive, with the device offline, on a driver fault or
 * never completed. It appends each test file's outcome counts and a table of its tests to
 * `GITHUB_STEP_SUMMARY` when set, so a GitHub Actions run gets them in its job summary.
 *
 * The project is named after its keyboard: `ja`, `en`, `ios-ja` or `ios-en`.
 *
 * Artifacts go to `out/` under the Vitest root, regardless of the working directory.
 *
 * @example
 * ```ts
 * import {deviceProject} from 'thumbjar/vitest'
 * import {defineConfig} from 'vitest/config'
 *
 * export default defineConfig({
 *   test: {
 *     projects: [
 *       deviceProject({
 *         keyboard: 'ja',
 *         page: 'dist/index.html',
 *         include: ['tests/*.test.ts'],
 *       }),
 *     ],
 *   },
 * })
 * ```
 *
 * @public
 */
export function deviceProject({
  device = 'android',
  keyboard,
  page,
  include,
  setupFiles = [],
}: DeviceProjectOptions): TestProjectInlineConfiguration {
  const name = device === 'ios' ? `ios-${keyboard}` : keyboard
  return {
    test: {
      name,
      environment: 'node',
      include,
      globalSetup: [
        fileURLToPath(import.meta.resolve('thumbjar/vitest/global-setup')),
      ],
      setupFiles: [
        fileURLToPath(import.meta.resolve('thumbjar/vitest/setup')),
        ...setupFiles,
      ],
      provide: {
        thumbjar: {version: 2, device, keyboard, page},
      },
      fileParallelism: false,
      retry: 0,
      testTimeout:
        device === 'ios'
          ? IOS_TEST_TIMEOUT_SECONDS * 1000
          : DEVICE_TEST_TIMEOUT_SECONDS * 1000,
      hookTimeout:
        device === 'ios'
          ? IOS_TEST_TIMEOUT_SECONDS * 1000
          : DEVICE_TEST_TIMEOUT_SECONDS * 1000,
    },
  }
}
