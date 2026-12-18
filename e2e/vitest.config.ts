import {fileURLToPath} from 'node:url'
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

/**
 * thumbjar's own device tests, run by `.github/workflows/device.yml` from this directory with
 * `thumbjar run`. `editor.html` is the correct page, and its `plantBeforeinputBug` action plants a bug.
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
    // SCRATCH (gestures probe P0): each project also holds its gesture file, which the scratch workflow selects.
    projects: [
      jarProject({
        device: 'android',
        keyboard: 'en-US',
        include: ['tests/en-US.test.ts', 'tests/gestures-en-US.test.ts'],
      }),
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        include: ['tests/ja-JP.test.ts', 'tests/gestures-ja-JP.test.ts'],
      }),
      jarProject({
        device: 'android',
        keyboard: 'ru-RU',
        include: ['tests/ru-RU.test.ts', 'tests/gestures-ru-RU.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'en-US',
        include: [
          'tests/ios-en-US.test.ts',
          'tests/ios-gestures-en-US.test.ts',
        ],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
        include: [
          'tests/ios-ja-JP.test.ts',
          'tests/ios-gestures-ja-JP.test.ts',
        ],
      }),
    ],
  },
})
