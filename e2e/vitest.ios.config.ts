import {fileURLToPath} from 'node:url'
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

// Scratch proof config: not for merge.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../node_modules/.vite', import.meta.url)),
  test: {
    reporters: ['default', 'github-actions'],
    projects: [
      deviceProject({
        device: 'ios',
        keyboard: 'en',
        page: 'page/editor.html',
        include: ['tests/ios-en.test.ts'],
      }),
      deviceProject({
        device: 'ios',
        keyboard: 'ja',
        page: 'page/editor.html',
        include: ['tests/ios-ja.test.ts'],
      }),
    ],
  },
})
