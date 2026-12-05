import {fileURLToPath} from 'node:url'
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

// Throwaway probe (branch probe/russian-generic): `thumbjar run probe/ru.test.ts --config probe/vitest.config.ts`
// from `e2e`. The project is `en` only so `thumbjar run` boots and prepares the emulator the usual way; the probe
// adds and drives Russian itself.
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../../node_modules/.vite', import.meta.url)),
  test: {
    projects: [
      deviceProject({
        keyboard: 'en',
        page: 'page/editor.html',
        include: ['probe/ru.test.ts'],
      }),
    ],
  },
})
