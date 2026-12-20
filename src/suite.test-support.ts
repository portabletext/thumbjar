import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {startVitest} from 'vitest/node'
import {SESSION_FILE, writeSession} from './session.ts'

/** The file outcome, errors and test results from `runSuite`. */
type SuiteResult = {
  file: string
  errors: string[]
  /** Each test's state, and for a skipped test the note it was skipped with, if any. */
  tests: Array<{name: string; state: string; note?: string}>
}

/** The device a suite types on, as `thumbjar run` prepared one. */
export type SuiteSession = {
  device?: 'android' | 'ios'
  keyboard?: string
  layout?: string
  page?: string
  /** The out directory, a new one unless the test names its own to read the artifacts. */
  out?: string
}

/**
 * Write the session file a suite's `openJar` reads, as `thumbjar run` writes one, and answer where it is.
 * `THUMBJAR_SESSION` names it to the Vitest the suite runs in.
 */
export function writeSuiteSession(session: SuiteSession = {}): string {
  const out = session.out ?? mkdtempSync(join(tmpdir(), 'thumbjar-device-'))
  const file = join(out, SESSION_FILE)
  writeSession(file, {
    device: session.device ?? 'android',
    ...(session.device === 'ios' ? {form: 'phone'} : {}),
    keyboard: session.keyboard ?? 'en-US',
    ...(session.layout === undefined ? {} : {layout: session.layout}),
    pageUrl: `http://localhost:8765/${session.page ?? 'editor.html'}`,
    out,
    keyMapFile: join(out, 'thumbjar-keys.json'),
  })
  return file
}

/**
 * Run one test file in a Vitest of its own, without reporters, and collect the
 * file's errors, each test's state and the note of a test skipped with one.
 * `file` and `setupFiles` are relative to `root`. For thumbjar's own tests of its
 * setup file and driver.
 */
export async function runSuite({
  root,
  file,
  setupFiles,
  testTimeout = 5_000,
  provide = {},
  session,
}: {
  root: string
  file: string
  setupFiles: string[]
  testTimeout?: number
  provide?: Record<string, unknown>
  /** The device the suite types on, which `thumbjar run` would have prepared. */
  session?: string
}): Promise<SuiteResult> {
  const exitCode = process.exitCode
  const vitest = await startVitest(
    'test',
    [],
    {
      root,
      config: false,
      watch: false,
      include: [file],
      setupFiles,
      testTimeout,
      reporters: [],
      ...(session === undefined ? {} : {env: {THUMBJAR_SESSION: session}}),
    },
    {test: {provide}},
  )
  try {
    const [testModule] = vitest.state.getTestModules()
    return {
      file: testModule!.state(),
      errors: testModule!.errors().map((error) => error.message ?? ''),
      tests: [...testModule!.children.allTests()].map((testCase) => {
        const result = testCase.result()
        return result.state === 'skipped' && result.note !== undefined
          ? {name: testCase.name, state: result.state, note: result.note}
          : {name: testCase.name, state: result.state}
      }),
    }
  } finally {
    await vitest.close()
    // The inner run marks a failed file in the exit code of the process it shares with this test.
    process.exitCode = exitCode
  }
}
