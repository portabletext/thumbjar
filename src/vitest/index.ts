import {fileURLToPath} from 'node:url'
import type {TestProjectInlineConfiguration} from 'vitest/config'
import {DEVICE_TEST_TIMEOUT_SECONDS} from '../device/budget.ts'
import type {KeyMap} from '../key-map.ts'

const IOS_TEST_TIMEOUT_SECONDS = 1200

export {countDeviceTests, runStepWorstSeconds} from '../device/budget.ts'

declare module 'vitest' {
  /**
   * Device project metadata supplied by `jarProject`.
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
    thumbjarKeys?: KeyMap
  }
}

/**
 * The options both devices take.
 */
type CommonOptions = {
  /** The project name. Defaults to the keyboard, plus `-<layout>` when given, prefixed `ios-` on iOS. */
  name?: string
  /** `ja` switches the keyboard to its Japanese QWERTY layout first, `en` leaves it on English. */
  keyboard: 'ja' | 'en'
  /**
   * The built page, relative to the config's root. thumbjar serves its directory and opens this file.
   * Global setup fetches it before any test runs.
   */
  page: string
  /** The device test files. */
  include: string[]
}

/**
 * Options of `jarProject`: Gboard on an Android device, the default, or the iOS Simulator's keyboard.
 *
 * @public
 */
export type JarProjectOptions =
  | (CommonOptions & {
      device?: 'android'
      /** The Gboard layout, which only the default project name uses. */
      layout?: string
    })
  | (CommonOptions & {device: 'ios'})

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
 * The project is named `name`, or after its keyboard: `ja`, `en`, `ios-ja` or `ios-en`, with `-<layout>` added
 * when a layout is given. Add setup files of your own with Vitest's `mergeConfig`; they run after thumbjar's.
 *
 * Artifacts go to `out/<project name>/` under the Vitest root, regardless of the working directory.
 *
 * @example
 * ```ts
 * import {jarProject} from 'thumbjar/vitest'
 * import {defineConfig} from 'vitest/config'
 *
 * export default defineConfig({
 *   test: {
 *     projects: [
 *       jarProject({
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
export function jarProject(
  options: JarProjectOptions,
): TestProjectInlineConfiguration {
  const {keyboard, page, include} = options
  const device = options.device ?? 'android'
  const layout = options.device === 'ios' ? undefined : options.layout
  const name =
    options.name ??
    `${device === 'ios' ? 'ios-' : ''}${keyboard}${layout === undefined ? '' : `-${layout}`}`
  return {
    test: {
      name,
      environment: 'node',
      include,
      globalSetup: [
        fileURLToPath(import.meta.resolve('thumbjar/vitest/global-setup')),
      ],
      setupFiles: [fileURLToPath(import.meta.resolve('thumbjar/vitest/setup'))],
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
