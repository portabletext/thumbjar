import {fileURLToPath} from 'node:url'
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'
import {ScreenReporter} from './screen-reporter.ts'

/**
 * The Slate vs PTE comparison, run by `.github/workflows/demo.yml` from this directory with
 * `thumbjar run`. `slate.html`, `pte.html` and `plain.html` are built into `page/` by `npm run build`.
 */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    reporters: [
      'default',
      ...(process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : []),
      // demo/mac.sh's terminal view; the default report still goes to its run.log.
      ...(process.env.DEMO_SCREEN
        ? [new ScreenReporter(process.env.DEMO_SCREEN)]
        : []),
    ],
    projects: [
      deviceProject({
        include: ['tests/*.test.ts'],
        outDir: fileURLToPath(new URL('out', import.meta.url)),
        pageUrl: 'http://localhost:8765/slate.html',
        summaryFile: process.env.GITHUB_STEP_SUMMARY,
        pageHint:
          'Run `npm run build` in `demo/` and serve `demo/page` with `thumbjar serve`.',
      }),
    ],
  },
})
