import {fileURLToPath} from 'node:url'
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

/**
 * The PTE demo, run from this directory with `npx thumbjar run tests/pte.<keyboard>.test.ts`.
 * `npm run build` builds `src/pte.html` into `page/`, which `thumbjar run` serves.
 */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    projects: [
      deviceProject({
        keyboard: 'en',
        page: 'page/pte.html',
        include: ['tests/pte.en.test.ts'],
      }),
      deviceProject({
        keyboard: 'ja',
        page: 'page/pte.html',
        include: ['tests/pte.ja.test.ts'],
      }),
    ],
  },
})
