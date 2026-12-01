import {resolve} from 'node:path'
import {createVitest} from 'vitest/node'
import {pagePort, pageUrl} from '../device/page-url.ts'

// `thumbjar run` starts this as a child, `project.ts <cwd> <config> <project>`, in the environment Vitest's CLI
// sets before it resolves the config, and caps it at `PAGE_URL_READ_SECONDS`. It works in `cwd`, the run's own,
// as the later `vitest run` does. Its last stdout line is the JSON
// `{pageUrl}` the project named `project` in the Vitest config `config` provides as `thumbjar.page`, as
// `deviceProject` sets it, or `{error}`. Vitest resolves the config and its projects without running global setup
// or collecting tests, and is closed before the line is written.

const [cwd, config, project] = process.argv.slice(2) as [string, string, string]
process.chdir(cwd)
let result: {pageUrl: string} | {error: string}
try {
  result = {pageUrl: await read(config, project)}
} catch (error) {
  result = {error: error instanceof Error ? error.message : String(error)}
}
// A config or plugin can leave handles open after Vitest closed, so exit once the answer is written.
process.stdout.write(`${JSON.stringify(result)}\n`, () =>
  process.exit('pageUrl' in result ? 0 : 1),
)

async function read(config: string, project: string): Promise<string> {
  const vitest = await createVitest({config: resolve(config), watch: false})
  try {
    const selected = vitest.projects.find(
      (candidate) => candidate.name === project,
    )
    if (selected === undefined) {
      throw new Error(
        `${config} has no project named ${project}, only ${vitest.projects.map((candidate) => candidate.name).join(', ')}`,
      )
    }
    const thumbjar = selected.getProvidedContext().thumbjar
    if (
      thumbjar === undefined ||
      typeof thumbjar.page !== 'string' ||
      thumbjar.page === ''
    ) {
      throw new Error(
        `project ${project} in ${config} provides no thumbjar metadata; define it with deviceProject`,
      )
    }
    return pageUrl(thumbjar.page, pagePort())
  } finally {
    await vitest.close()
  }
}
