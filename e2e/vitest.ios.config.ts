import {fileURLToPath} from 'node:url'
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

// Scratch diagnosis config for thumbjar#78: not for merge. The two keyboards the diagnosis legs run, each
// with the test file of that language from the Mac proof (proof7.sh).
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // Vitest puts its results cache in `node_modules/.vite` under `root`, and a `node_modules` here would
  // make `npx --no thumbjar` take this directory as the package.
  cacheDir: fileURLToPath(new URL('../node_modules/.vite', import.meta.url)),
  test: {
    reporters: ['default', 'github-actions'],
    projects: [
      jarProject({
        device: 'ios',
        keyboard: 'en-US',
        page: 'page/editor.html',
        include: ['tests/ios-en.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
        page: 'page/editor.html',
        include: ['tests/ios-ja.test.ts', 'tests/ios-ja-commit.test.ts'],
      }),
    ],
  },
})
