import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    name: 'unit',
    environment: 'node',
    include: ['src/**/*.test.ts', 'android/**/*.test.ts'],
    provide: {
      thumbjar: {
        version: 2,
        device: 'android',
        keyboard: 'en',
        page: 'editor.html',
      },
    },
    env: {
      // The fixture suites run thumbjar's setup file, which would append their summaries to a CI job's own.
      GITHUB_STEP_SUMMARY: '',
      THUMBJAR_OUT_DIR:
        process.env.THUMBJAR_OUT_DIR ??
        mkdtempSync(join(tmpdir(), 'thumbjar-unit-')),
    },
  },
})
