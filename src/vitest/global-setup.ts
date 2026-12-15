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
import {VERDICT_INPUTS} from '../records.ts'
import {readSession} from '../session.ts'
import type {} from './context.ts'

/**
 * Fail before any test when there is no device to type on or no page to open. The device itself, its
 * keyboard and the key map reach the tests through the session `thumbjar run` writes, not through here.
 *
 * The out directory is the session's, the one `thumbjar run` writes to, so this project and the run around
 * it agree on where the records go. The run owns what is in it: it empties the directory before its first
 * attempt, or removes its own records from it when it is a symlink, and moves the first attempt's aside
 * before a retry, so everything there belongs to the attempt running now, whether an earlier `vitest run`
 * in the same command or an `openJar` call before it wrote it. Without a session the out directory is `out`
 * under the Vitest root, for a `vitest run` started on its own, which has no run to empty it and no device to
 * type on either; there the `verdict.json` and records of an earlier run are removed, since they are appended
 * to and would be read as this run's.
 *
 * @public
 */
export default async function setup(
  project: Pick<TestProject, 'getProvidedContext'> & {
    provide?: TestProject['provide']
    globalConfig?: {root?: string}
  },
): Promise<void> {
  const session =
    process.env.THUMBJAR_SESSION === undefined
      ? undefined
      : readSession(process.env.THUMBJAR_SESSION)
  // The top-level Vitest root, not this project's own root, for a run without a session to read.
  const root = project.globalConfig?.root ?? process.cwd()
  const outDir = session?.out ?? join(root, 'out')
  if (session === undefined) {
    for (const name of VERDICT_INPUTS) {
      try {
        rmSync(join(outDir, name), {force: true})
      } catch (error) {
        console.warn(
          `${join(outDir, name)} from an earlier run not removed: ${String(error)}`,
        )
      }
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
        `No Android device to type on (${state}). Start your command with \`thumbjar run --device android --keyboard ${thumbjar.keyboard} --page ${thumbjar.page} -- <command>\`, which boots and prepares the emulator, see the thumbjar README.`,
      )
    }
  }
  await checkPage(
    pageUrl(thumbjar.page, pagePort()),
    `Build the page and serve ${dirname(thumbjar.page)} with \`thumbjar serve\`.`,
  )
}
