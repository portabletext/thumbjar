import {fileURLToPath} from 'node:url'
import type {TestProjectInlineConfiguration} from 'vitest/config'
import {DEVICE_TEST_TIMEOUT_SECONDS} from '../device/budget.ts'
import {IOS_TEST_TIMEOUT_SECONDS} from '../ios/budget.ts'
import type {KeyMap} from '../key-map.ts'
import {regionalKeyboard, resolveKeyboard} from '../keyboard.ts'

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
      keyboard: string
      layout?: string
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
  /** The keyboard's regional BCP-47 tag, such as `ja-JP` or `en-US`. */
  keyboard: string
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
      /** The layout name shown in Gboard settings. */
      layout?: string
    })
  | (CommonOptions & {device: 'ios'})

/**
 * A Vitest project that types on one device (`android` by default, or the iOS Simulator): Node environment, one file at a
 * time, no Vitest retry (on Android `jar(context).run()` retries eligible driver faults once; on iOS it makes one attempt), and a test timeout that
 * covers the driver's worst case.
 *
 * Global setup fails the run before any test when the page does not answer, or on Android when `adb` has no device.
 * The iOS backend uses a local Appium XCUITest server on port 4723 and makes one attempt, without a retry.
 * A setup file fails a test file in which an adb process outlived SIGKILL or the page threw while the
 * driver typed, or whose `test.fails` test ended inconclusive, with the device offline, on a driver fault or
 * never completed. It appends each test file's outcome counts and a table of its tests to
 * `GITHUB_STEP_SUMMARY` when set, so a GitHub Actions run gets them in its job summary.
 *
 * The project is named `name` or after its keyboard tag, prefixed `ios-` on iOS, with `-<layout>` added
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
 *         keyboard: 'ja-JP',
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
  const {page, include} = options
  const device = options.device ?? 'android'
  const {keyboard, layout} =
    options.device === 'ios'
      ? {keyboard: regionalKeyboard(options.keyboard), layout: undefined}
      : resolveKeyboard(options.keyboard, options.layout)
  if (device === 'ios' && keyboard !== 'ja-JP' && keyboard !== 'en-US') {
    throw new Error(`Keyboard ${keyboard} is not supported on iOS yet.`)
  }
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
        thumbjar: {
          version: 2,
          device,
          keyboard,
          page,
          ...(layout === undefined ? {} : {layout}),
        },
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
