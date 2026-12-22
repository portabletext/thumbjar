import {fileURLToPath} from 'node:url'
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

/**
 * thumbjar's own device tests, run by `.github/workflows/device.yml` from this directory with
 * `thumbjar run`. `case-mistake/specimen.test.ts` is in no project here: the en-US phone rows run it in a child of their
 * own, through `case-mistake/run-specimen.ts`. `editor.html` is the correct page, and its `plantBeforeinputBug` action plants a bug.
 */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // Vitest puts its results cache in `node_modules/.vite` under `root`. A `node_modules` here would make npm take this
  // directory as the package, where `npx --no thumbjar` in `.github/workflows/device.yml` cannot find thumbjar's own bin.
  cacheDir: fileURLToPath(new URL('../node_modules/.vite', import.meta.url)),
  test: {
    reporters:
      process.env.GITHUB_ACTIONS === 'true'
        ? ['default', 'github-actions']
        : ['default'],
    projects: [
      jarProject({
        device: 'android',
        keyboard: 'en-US',
        include: ['tests/en-US.test.ts', 'tests/android-probe-focus.test.ts'],
      }),
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        include: ['tests/ja-JP.test.ts'],
      }),
      jarProject({
        device: 'android',
        keyboard: 'ru-RU',
        include: ['tests/ru-RU.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'en-US',
        include: ['tests/ios-en-US.test.ts', 'tests/ios-probe-focus.test.ts'],
      }),
      jarProject({
        device: 'ios',
        form: 'tablet',
        keyboard: 'en-US',
        include: [
          'tests/ios-tablet-en-US.test.ts',
          'tests/ios-tablet-cache.test.ts',
        ],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
        include: ['tests/ios-ja-JP.test.ts'],
      }),
    ],
  },
})
