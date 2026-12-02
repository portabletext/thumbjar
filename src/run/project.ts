import {existsSync, realpathSync, statSync} from 'node:fs'
import {relative, resolve} from 'node:path'
import {createVitest} from 'vitest/node'

// `thumbjar run` starts this as a child, `project.ts <cwd> <config> <file>`, in the environment Vitest's CLI
// sets before it resolves the config, and caps it at `PAGE_URL_READ_SECONDS`. It works in `cwd`, the run's own,
// as the later `vitest run` does, so `config` and `file` are relative to it. Its last stdout line is the JSON
// {@link Found} of the one device project, as `deviceProject` defines it, whose test files include `file`, or
// `{error, root?}`, with the root once Vitest resolved it. Vitest resolves the config and its projects without running global setup or collecting tests, and is
// closed before the line is written. Without `file`, it answers `{root}` once Vitest resolved the config, for the
// Android action's steps that look for the run's `out` directory.

/** The device project that includes the file. `page`, `file` and `root` are absolute. */
type Found = {
  project: string
  keyboard: 'ja' | 'en'
  page: string
  file: string
  root: string
}

const [cwd, config, file] = process.argv.slice(2) as [
  string,
  string,
  string | undefined,
]
process.chdir(cwd)
let root: string | undefined
let result: Found | {root: string} | {error: string; root?: string}
try {
  result =
    file === undefined
      ? {root: await rootOf(resolve(config))}
      : await find(resolve(config), resolve(file))
} catch (error) {
  result = {
    error: error instanceof Error ? error.message : String(error),
    ...(root === undefined ? {} : {root}),
  }
}
// A config or plugin can leave handles open after Vitest closed, so exit once the answer is written.
process.stdout.write(`${JSON.stringify(result)}\n`, () =>
  process.exit('error' in result ? 1 : 0),
)

async function rootOf(config: string): Promise<string> {
  const vitest = await load(config)
  try {
    return vitest.config.root
  } finally {
    await vitest.close()
  }
}

function load(config: string) {
  if (!existsSync(config)) {
    throw new Error(`no Vitest config at ${config}; pass it with --config`)
  }
  return createVitest({config, watch: false})
}

async function find(config: string, file: string): Promise<Found> {
  const vitest = await load(config)
  try {
    // Pages and artifacts belong to the top-level root, even for a project with a root of its own.
    root = vitest.config.root
    if (!existsSync(file)) {
      throw new Error(`no test file at ${file}`)
    }
    // Vitest realpaths its root, so a file reached through a symlink is compared by its real path.
    const real = realpathSync(file)
    const matches = []
    for (const project of vitest.projects) {
      const thumbjar = project.getProvidedContext().thumbjar
      if (thumbjar?.version !== 2) {
        continue
      }
      const {testFiles} = await project.globTestFiles()
      if (
        testFiles.some(
          (testFile) => existsSync(testFile) && realpathSync(testFile) === real,
        )
      ) {
        matches.push({name: project.name, ...thumbjar})
      }
    }
    const shown = relative(process.cwd(), file)
    const [match] = matches
    if (match === undefined) {
      throw new Error(
        `no device project in ${relative(process.cwd(), config)} includes ${shown}`,
      )
    }
    if (matches.length > 1) {
      throw new Error(
        `${shown} is in more than one device project: ${matches.map(({name}) => name).join(', ')}`,
      )
    }
    if (match.device === 'ios') {
      throw new Error(
        `${shown} is in the iOS project ${match.name}; thumbjar run drives Android only, see docs/ios.md`,
      )
    }
    const page = resolve(root, match.page)
    if (!existsSync(page) || !statSync(page).isFile()) {
      throw new Error(
        `project ${match.name}'s page ${match.page} is not at ${page}; build it first`,
      )
    }
    return {project: match.name, keyboard: match.keyboard, page, file, root}
  } finally {
    await vitest.close()
  }
}
