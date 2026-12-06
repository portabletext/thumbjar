import {fileURLToPath} from 'node:url'
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../node_modules/.vite', import.meta.url)),
  test: {
    reporters: process.env.GITHUB_ACTIONS
      ? ['default', 'github-actions']
      : ['default'],
    projects: (['en', 'ja'] as const).map((keyboard) =>
      deviceProject({
        device: 'ios',
        keyboard,
        page: 'page/ios-walk.html',
        include: ['tests/ios-walk.test.ts'],
      }),
    ),
  },
})
