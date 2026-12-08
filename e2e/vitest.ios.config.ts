import {fileURLToPath} from 'node:url'
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

// Scratch proof config: not for merge.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../node_modules/.vite', import.meta.url)),
  test: {
    reporters: ['default', 'github-actions'],
    projects: [
      jarProject({
        device: 'ios',
        keyboard: 'en-US',
        page: 'page/editor.html',
        include: ['tests/ios-en-US.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
        page: 'page/editor.html',
        include: ['tests/ios-ja-JP.test.ts'],
      }),
    ],
  },
})
