import {spawn} from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {CALLS_FILE, type CallRecord, TESTS_FILE} from '../../src/records.ts'
import {readSession, SESSION_VERSION} from '../../src/session.ts'

/** The name of the specimen's one test, which `specimen.test.ts` declares. */
export const SPECIMEN_TEST = 'Scenario: A caret tap with text selected'

/** What the specimen's own `vitest run` did, and the records it wrote. */
export type Specimen = {
  exitCode: number | null
  /** Everything the child printed, which is also in `output.txt` of the specimen's directory. */
  output: string
  tests: Array<{name: string; state: string; calls: string[]}>
  calls: CallRecord[]
}

/**
 * Run `specimen.test.ts` in a child `vitest run` on the device the row prepared. The child reads a copy of
 * the row's session whose `out` is a directory of its own, so its records and artifacts stay out of the
 * row's: the row's verdict is built from the row's records only, and the specimen's intended failure does
 * not reach it. The device and its turn server are the row's: this process holds no turn, so the child's
 * call takes it from the live server, and a second `thumbjar run` is not needed.
 */
export async function runSpecimen(
  device: 'android' | 'ios',
  signal: AbortSignal,
): Promise<Specimen> {
  const file = process.env.THUMBJAR_SESSION
  const session = file === undefined ? undefined : readSession(file)
  if (file === undefined || session === undefined) {
    throw new Error(
      'The specimen needs the session `thumbjar run` prepared, and THUMBJAR_SESSION does not name one.',
    )
  }
  // A new directory each time, so the records the child appends are this run's alone.
  const out = join(session.out, 'case-mistake-specimen')
  rmSync(out, {recursive: true, force: true})
  mkdirSync(out, {recursive: true})
  // The driver reads what preparation wrote to `out`, such as the Gboard layout it set on Android, so the
  // specimen gets that file too. The key map is named in the session, so it is read where it is.
  const layout = join(session.out, 'gboard-layout.json')
  if (existsSync(layout)) {
    copyFileSync(layout, join(out, 'gboard-layout.json'))
  }
  const copy = join(out, 'thumbjar-session.json')
  const {version: _version, id: _id, ...fields} = session
  writeFileSync(
    copy,
    `${JSON.stringify({version: SESSION_VERSION, id: 'case-mistake-specimen', ...fields, out}, null, 2)}\n`,
  )
  const bin = join(
    createRequire(import.meta.url).resolve('vitest/package.json'),
    '..',
    'vitest.mjs',
  )
  const child = spawn(
    process.execPath,
    [bin, 'run', '--config', 'case-mistake/vitest.config.ts'],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: {
        ...process.env,
        THUMBJAR_SESSION: copy,
        THUMBJAR_SPECIMEN_DEVICE: device,
        // The specimen's red entry belongs in neither the job summary nor the log's annotations.
        GITHUB_STEP_SUMMARY: '',
        GITHUB_ACTIONS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      // When the outer test ends first, on its timeout, the child is stopped with it, so it cannot go on
      // taking turns on the device while the row runs its next test.
      signal,
    },
  )
  let output = ''
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  writeFileSync(join(out, 'output.txt'), output)
  return {
    exitCode,
    output,
    tests: lines<Specimen['tests'][number]>(join(out, TESTS_FILE)),
    calls: lines<CallRecord>(join(out, CALLS_FILE)),
  }
}

/** The records of a file the child appended, none when it wrote none. */
function lines<Entry>(file: string): Entry[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Entry)
  } catch {
    return []
  }
}
