import {existsSync, realpathSync, statSync} from 'node:fs'
import {relative, resolve} from 'node:path'
import {createVitest, type TestProject, type Vitest} from 'vitest/node'
import {deviceTestFileSeconds, iosTestFileSeconds} from '../device/budget.ts'
import type {} from './context.ts'

// `thumbjar run` starts this as a child, `project.ts <cwd> <config> <file>`, in the environment Vitest's CLI
// sets before it resolves the config, and caps it at `PAGE_URL_READ_SECONDS`. It works in `cwd`, the run's own,
// as the later `vitest run` does, so `config` and `file` are relative to it. Its last stdout line is the JSON
// {@link Found} of the one device project, as `jarProject` defines it, whose test files include `file`, or
// `{error, root?}`, with the root once Vitest resolved it. Vitest resolves the config and its projects, then collects
// the file's tests in that project without running global setup or any test, and is closed before the line is written.

/**
 * The device project that includes the file. `page`, `file` and `root` are absolute. `tests` is how many tests Vitest
 * collected from the file, skipped ones included, and `seconds` the test stage's cap for that many.
 */
type Found = {
  project: string
  /** The platform the project types on, which decides the backend `thumbjar run` drives it with. */
  device: 'android' | 'ios'
  keyboard: string
  layout?: string
  page: string
  file: string
  root: string
  tests: number
  seconds: number
}

/** The test stage's cap for `tests` tests of a `device` file, each platform over its own test timeout. */
function capSeconds(device: 'android' | 'ios', tests: number): number {
  return device === 'ios'
    ? iosTestFileSeconds(tests)
    : deviceTestFileSeconds(tests)
}

const [cwd, config, file] = process.argv.slice(2) as [string, string, string]
process.chdir(cwd)
let root: string | undefined
let result: Found | {error: string; root?: string}
try {
  result = await find(resolve(config), resolve(file))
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

function load(config: string) {
  if (!existsSync(config)) {
    throw new Error(`no Vitest config at ${config}; pass it with --config`)
  }
  // Vitest's own output goes to stderr, so the answer stays the last line of stdout.
  return createVitest(
    'test',
    {config, watch: false},
    {},
    {stdout: process.stderr, stderr: process.stderr},
  )
}

/**
 * How many tests Vitest collects from `file` in `project`, skipped ones included: it imports the file as `vitest run`
 * does, so `test.for` and `test.each` tables, tests made in a loop and tests in `describe` all count. Global setup,
 * which checks for a device, is left out, and no test or hook runs.
 */
async function countTests(
  vitest: Vitest,
  project: TestProject,
  file: string,
): Promise<number> {
  for (const each of vitest.projects) {
    each.config.globalSetup = []
  }
  const {testModules} = await vitest.collectTests([
    project.createSpecification(file),
  ])
  const [module] = testModules
  const [error] = module?.errors() ?? []
  if (module === undefined || error !== undefined) {
    throw new Error(
      `Vitest could not collect the tests in ${relative(process.cwd(), file)}: ${error?.message ?? 'no test module'}`,
    )
  }
  const tests = [...module.children.allTests()].length
  if (tests === 0) {
    throw new Error(
      `Vitest collected no tests in ${relative(process.cwd(), file)}`,
    )
  }
  return tests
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
    const matches: {
      name: string
      project: TestProject
      testFile: string
      device: 'android' | 'ios'
      keyboard: string
      layout?: string
      page: string
    }[] = []
    for (const project of vitest.projects) {
      const thumbjar = project.getProvidedContext().thumbjar
      if (thumbjar?.version !== 2) {
        continue
      }
      const {testFiles} = await project.globTestFiles()
      const testFile = testFiles.find(
        (testFile) => existsSync(testFile) && realpathSync(testFile) === real,
      )
      if (testFile !== undefined) {
        matches.push({name: project.name, project, testFile, ...thumbjar})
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
    const page = resolve(root, match.page)
    if (!existsSync(page) || !statSync(page).isFile()) {
      throw new Error(
        `project ${match.name}'s page ${match.page} is not at ${page}; build it first`,
      )
    }
    const tests = await countTests(vitest, match.project, match.testFile)
    return {
      project: match.name,
      device: match.device,
      keyboard: match.keyboard,
      page,
      file,
      root,
      tests,
      seconds: capSeconds(match.device, tests),
      ...(match.layout === undefined ? {} : {layout: match.layout}),
    }
  } finally {
    await vitest.close()
  }
}
