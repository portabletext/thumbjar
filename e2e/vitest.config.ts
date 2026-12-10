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
    projects: [
      jarProject({
        keyboard: 'en-US',
        page: 'page/editor.html',
        include: ['tests/en-US.test.ts'],
      }),
      jarProject({
        keyboard: 'ja-JP',
        page: 'page/editor.html',
        include: ['tests/ja-JP.test.ts'],
      }),
      jarProject({
        keyboard: 'ru-RU',
        page: 'page/editor.html',
        include: ['tests/ru-RU.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'en-US',
        page: 'page/editor.html',
        include: ['tests/ios-en-US.test.ts'],
      }),
      // Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge. Its own project, so the
      // scratch workflow runs this one file and `thumbjar run tests/ios-en-US.test.ts` keeps the project it
      // already had.
      jarProject({
        name: 'ios-first-tap',
        device: 'ios',
        keyboard: 'en-US',
        page: 'page/editor.html',
        include: ['tests/ios-first-tap.test.ts'],
      }),
    ],
  },
})
