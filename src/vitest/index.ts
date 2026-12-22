import {fileURLToPath} from 'node:url'
import type {TestProjectInlineConfiguration} from 'vitest/config'
import {DEVICE_TEST_TIMEOUT_SECONDS} from '../device/budget.ts'
import {IOS_TEST_TIMEOUT_SECONDS} from '../ios/budget.ts'
import {isForm, unsupportedKeyboard} from '../ios/form.ts'
import {regionalKeyboard, resolveKeyboard} from '../keyboard.ts'
import type {} from './context.ts'

export {
  expectConversionRowGone,
  expectFailure,
  expectPageException,
  jar,
  type FailureExpectation,
} from './jar.ts'
export {jarTarget, type JarTarget} from './target.ts'

/**
 * The options both devices take.
 */
type CommonOptions = {
  /** The project name. Defaults to the keyboard, plus `-<layout>` when given, prefixed `ios-` on phone or `ios-tablet-` on tablet. */
  name?: string
  /**
   * The keyboard's regional BCP-47 tag, such as `ja-JP` or `en-US`: the one `thumbjar run --keyboard` names.
   * Global setup fails before any test when the run prepared another.
   */
  keyboard: string
  /** The device test files. */
  include: string[]
}

/**
 * Options of `jarProject`: Gboard on an Android device or the iOS Simulator's keyboard.
 *
 * @public
 */
export type JarProjectOptions =
  | (CommonOptions & {
      device: 'android'
      /** The layout name shown in Gboard settings, the one `thumbjar run --layout` names. */
      layout?: string
    })
  | (CommonOptions & {
      device: 'ios'
      /** Defaults to phone. Tablet requires an iPad Pro 11-inch in portrait and the en-US keyboard. */
      form?: 'phone' | 'tablet'
    })

/**
 * A Vitest project that types on one device, Gboard on Android or the iOS Simulator's keyboard: Node environment, one file at a
 * time, no Vitest retry (on Android `jar(context).run()` retries eligible driver faults once; on iOS it makes one attempt), and a test timeout that
 * covers the driver's worst case.
 *
 * Run it under `thumbjar run`, which prepares the device and serves the page before it starts your command.
 * Global setup fails the run before any test when there is no such run, or when its device, form, keyboard or
 * layout is not the project's, naming both and the `thumbjar run` line to use.
 * The iOS backend uses a local Appium XCUITest server on port 4723 and makes one attempt, without a retry.
 * A setup file fails a test file in which an adb process outlived SIGKILL or the page threw while the
 * driver typed, other than the exception a `test.fails` test declared and matched, or whose
 * `test.fails` test ended inconclusive, with the device offline, on a driver fault or never completed, or
 * had an unaccepted `conversion-row-gone` or `composition-split` call or an unmet declaration. It appends each test file's
 * outcome counts and a table of its tests to
 * `GITHUB_STEP_SUMMARY` when set, so a GitHub Actions run gets them in its job summary.
 *
 * The project is named `name` or after its keyboard tag, prefixed `ios-` on phone or `ios-tablet-` on tablet, with `-<layout>` added
 * when a layout is given. Add setup files of your own with Vitest's `mergeConfig`; they run after thumbjar's.
 *
 * Artifacts go to `out/<project name>/` under the directory `thumbjar run` was started in, which its session
 * names.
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
 *         device: 'android',
 *         keyboard: 'ja-JP',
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
  const {include, device} = options
  if ('form' in options && options.form !== undefined) {
    if (options.device !== 'ios') {
      throw new Error('`form` is for iOS projects; Android projects take none.')
    }
    if (!isForm(options.form)) {
      throw new Error(
        `Unknown form ${JSON.stringify(options.form)}. Use 'phone' or 'tablet'.`,
      )
    }
  }
  const form = device === 'ios' ? (options.form ?? 'phone') : undefined
  const {keyboard, layout} =
    options.device === 'ios'
      ? {keyboard: regionalKeyboard(options.keyboard), layout: undefined}
      : resolveKeyboard(options.keyboard, options.layout)
  const problem = form && unsupportedKeyboard(form, keyboard)
  if (problem) {
    throw new Error(problem)
  }
  if (device === 'ios' && keyboard !== 'ja-JP' && keyboard !== 'en-US') {
    throw new Error(`Keyboard ${keyboard} is not supported on iOS yet.`)
  }
  const prefix =
    form === 'tablet' ? 'ios-tablet-' : form === 'phone' ? 'ios-' : ''
  const name =
    options.name ??
    `${prefix}${keyboard}${layout === undefined ? '' : `-${layout}`}`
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
          version: 3,
          device,
          ...(form ? {form} : {}),
          keyboard,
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
