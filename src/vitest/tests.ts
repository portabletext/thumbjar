import {pathToFileURL} from 'node:url'

// `thumbjar run`'s test stage, `tests.ts <vitest/node> <config> <project> <file>`, with `config` and `file`
// absolute. It runs exactly `file` in `project`: Vitest's CLI file filter also matches every file whose path
// starts with it, so this runs the one test specification instead. Exits as `vitest run` would.

const [vitestNode, config, project, file] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
]
// What Vitest's CLI sets before it resolves the config.
process.env.TEST = 'true'
process.env.VITEST = 'true'
process.env.NODE_ENV ??= 'test'
try {
  const {createVitest}: typeof import('vitest/node') = await import(
    pathToFileURL(vitestNode).href
  )
  const vitest = await createVitest('test', {
    config,
    run: true,
    watch: false,
    project,
  })
  try {
    await vitest.standalone()
    await vitest.runTestSpecifications(
      [vitest.getProjectByName(project).createSpecification(file)],
      true,
    )
  } finally {
    await vitest.exit()
  }
} catch (error) {
  console.error(error)
  process.exitCode ??= 1
  process.exit()
}
