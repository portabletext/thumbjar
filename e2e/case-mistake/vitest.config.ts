import {fileURLToPath} from 'node:url'
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

/**
 * The specimen of `specimen.test.ts`, which `run-specimen.ts` runs under the row's own `thumbjar run`. It is
 * in no project of `../vitest.config.ts`, so a row's `vitest run` never picks it up. The device comes from the
 * row, in `THUMBJAR_SPECIMEN_DEVICE`; the keyboard is en-US on both.
 */
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../../node_modules/.vite', import.meta.url)),
  test: {
    projects: [
      jarProject({
        device:
          process.env.THUMBJAR_SPECIMEN_DEVICE === 'ios' ? 'ios' : 'android',
        keyboard: 'en-US',
        include: ['case-mistake/specimen.test.ts'],
      }),
    ],
  },
})
