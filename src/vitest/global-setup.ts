import {rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join} from 'node:path'
import type {TestProject} from 'vitest/node'
import {adb} from '../device/adb.ts'
import {
  GLOBAL_SETUP_ADB_SECONDS,
  GLOBAL_SETUP_PAGE_SECONDS,
} from '../device/budget.ts'
import {checkPage, pagePort, pageUrl} from '../device/page-url.ts'
import {CALLS_FILE, TESTS_FILE} from '../records.ts'
import type {} from './context.ts'

/**
 * Remove the `verdict.json` and the records an earlier run left in the out directory, then fail before any
 * test when there is no device to type on or no page to open. The device itself, its keyboard and the key
 * map reach the tests through the session `thumbjar run` writes, not through here.
 *
 * @public
 */
export default async function setup(
  project: Pick<TestProject, 'getProvidedContext'> & {
    provide?: TestProject['provide']
    globalConfig?: {root?: string}
  },
): Promise<void> {
  // The top-level Vitest root, not this project's own root.
  const root = project.globalConfig?.root ?? process.cwd()
  const outDir = join(root, 'out')
  // The records are appended to, so an earlier run's lines would be read as this run's. `thumbjar run`
  // empties the whole directory first; a plain `vitest run` over an out directory it left does not.
  for (const name of ['verdict.json', CALLS_FILE, TESTS_FILE]) {
    try {
      rmSync(join(outDir, name), {force: true})
    } catch (error) {
      console.warn(
        `${join(outDir, name)} from an earlier run not removed: ${String(error)}`,
      )
    }
  }
  // This project's workers write their artifacts here.
  project.provide?.('thumbjarOutDir', outDir)
  const context = project.getProvidedContext()
  const thumbjar = context.thumbjar
  if (thumbjar === undefined) {
    throw new Error(
      'The global setup needs `thumbjar` in the provided context; define the project with `jarProject`.',
    )
  }
  if (thumbjar.device === 'ios') {
    try {
      createRequire(import.meta.url).resolve('webdriverio')
      const response = await fetch('http://127.0.0.1:4723/status', {
        signal: AbortSignal.timeout(GLOBAL_SETUP_PAGE_SECONDS * 1000),
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
    } catch {
      throw new Error(
        'iOS needs the optional `webdriverio` peer dependency and an Appium XCUITest server on port 4723, see the thumbjar README.',
      )
    }
  } else {
    const state = await adb(['get-state'], GLOBAL_SETUP_ADB_SECONDS).then(
      (stdout) => stdout.trim(),
      (error: NodeJS.ErrnoException) =>
        error.code === 'ENOENT' ? 'adb is not on PATH' : error.message.trim(),
    )
    if (state !== 'device') {
      throw new Error(
        `No Android device to type on (${state}). Run the test file with \`thumbjar run <file>\`, which boots and prepares the emulator, see the thumbjar README.`,
      )
    }
  }
  await checkPage(
    pageUrl(thumbjar.page, pagePort()),
    `Build the page and serve ${dirname(thumbjar.page)} with \`thumbjar serve\`.`,
  )
}
