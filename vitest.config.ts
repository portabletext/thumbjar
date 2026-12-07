import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    name: 'unit',
    environment: 'node',
    include: ['src/**/*.test.ts'],
    provide: {
      thumbjar: {
        version: 2,
        device: 'android',
        keyboard: 'en-US',
        page: 'editor.html',
      },
      // The out directory thumbjar's global setup provides to a device project.
      thumbjarOutDir: mkdtempSync(join(tmpdir(), 'thumbjar-unit-')),
    },
    env: {
      // The fixture suites run thumbjar's setup file, which would append their summaries to a CI job's own.
      GITHUB_STEP_SUMMARY: '',
    },
  },
})
