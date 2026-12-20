import {spawn} from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {expect, expectTypeOf, test} from 'vitest'
import {jarProject, jarTarget, type JarTarget} from './index.ts'

test('reads the unit project’s device, typed by device', () => {
  const target = jarTarget()
  expect(target).toEqual({device: 'android', keyboard: 'en-US'})
  expectTypeOf(target).toEqualTypeOf<JarTarget>()
  expectTypeOf(target.device).toEqualTypeOf<'android' | 'ios'>()
  if (target.device === 'ios') {
    expectTypeOf(target).toEqualTypeOf<{
      device: 'ios'
      form: 'phone' | 'tablet'
      keyboard: string
    }>()
    // @ts-expect-error An iOS project has no layout.
    void target.layout
  } else {
    expectTypeOf(target.layout).toEqualTypeOf<string | undefined>()
  }
})

/** The child's own deadline, below the test's timeout, so the test always gets to clean up. */
const CHILD_DEADLINE_MS = 40_000

/**
 * Runs `node args` in its own process group and resolves to 0, or to a description of how it failed.
 * At the deadline it kills the whole group, workers included, so nothing outlives the test.
 */
function runChild(
  args: string[],
  cwd: string,
  deadlineMs: number,
): Promise<0 | string> {
  return new Promise((done) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: {...process.env, CI: 'true'},
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    let timedOut = false
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const killGroup = () => {
      try {
        // A negative pid is the process group, which the child leads.
        process.kill(-(child.pid as number), 'SIGKILL')
      } catch {
        // The group is already gone.
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      killGroup()
    }, deadlineMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      killGroup()
      done(`spawn failed: ${error.message}`)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      // Workers the child left behind are in its group.
      killGroup()
      done(
        timedOut
          ? `timed out after ${deadlineMs}ms: ${stderr}`
          : code === 0
            ? 0
            : `exit ${code}: ${stderr}`,
      )
    })
  })
}

/** The project, as a test file in it reads it at collection time and in a test. */
type Reading =
  | {
      moduleScope: unknown
      helper: unknown
      inTest: unknown
      distinct: boolean
      afterMutation: unknown
      mode: string
    }
  | {error: string}

test('a test file reads its project’s device and keyboard in any pool, or is told why it cannot', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-target-'))
  try {
    const results = join(directory, 'results')
    mkdirSync(results)
    // An ES module package, so Vite loads the config as one, as it does a consumer's.
    writeFileSync(
      join(directory, 'package.json'),
      JSON.stringify({type: 'module'}),
    )
    const sources = {
      src: pathToFileURL(resolve('src/vitest/index.ts')).href,
      dist: pathToFileURL(resolve('dist/vitest/index.js')).href,
    }
    // A helper the test file imports, which reads the project when the test file is collected.
    writeFileSync(
      join(directory, 'helper.ts'),
      [
        `import {jarTarget} from ${JSON.stringify(sources.src)}`,
        'export const helperTarget = (() => {',
        '  try {',
        '    return jarTarget()',
        '  } catch (error) {',
        '    return {error: (error as Error).message}',
        '  }',
        '})()',
        '',
      ].join('\n'),
    )
    const testFile = (from: string) =>
      [
        "import {writeFileSync} from 'node:fs'",
        "import {join} from 'node:path'",
        "import {test} from 'vitest'",
        `import {jarTarget} from ${JSON.stringify(from)}`,
        "import {helperTarget} from './helper.ts'",
        '',
        'let error: string | undefined',
        'let moduleScope: unknown',
        'try {',
        '  moduleScope = jarTarget()',
        '} catch (thrown) {',
        '  error = (thrown as Error).message',
        '}',
        // Collection time: the project picks the test's mode, as a test that fails on iOS would.
        "const enterTest = error === undefined && jarTarget().device === 'ios' ? test.fails : test",
        '',
        "enterTest('reads the project', ({task}) => {",
        `  const file = join(${JSON.stringify(results)}, \`\${task.file.projectName}.json\`)`,
        '  if (error !== undefined) {',
        '    writeFileSync(file, JSON.stringify({error}))',
        '    return',
        '  }',
        '  const first = jarTarget()',
        '  const second = jarTarget()',
        "  ;(first as {keyboard: string}).keyboard = 'xx-XX'",
        '  writeFileSync(',
        '    file,',
        '    JSON.stringify({',
        '      moduleScope,',
        '      helper: helperTarget,',
        '      inTest: second,',
        '      distinct: first !== second,',
        '      afterMutation: jarTarget(),',
        "      mode: task.fails ? 'fails' : 'test',",
        '    }),',
        '  )',
        "  if (second.device === 'ios') {",
        "    throw new Error('an iOS test that is expected to fail')",
        '  }',
        '})',
        '',
      ].join('\n')
    writeFileSync(join(directory, 'src.test.ts'), testFile(sources.src))
    writeFileSync(join(directory, 'dist.test.ts'), testFile(sources.dist))

    const provided = (options: Parameters<typeof jarProject>[0]) =>
      jarProject(options).test?.provide ?? {}
    const project = (
      name: string,
      provide: unknown,
      pool: 'forks' | 'threads',
      isolate: boolean,
      include = 'src.test.ts',
    ) => ({test: {name, include: [include], provide, pool, isolate}})
    const projects = [
      project(
        'android-layout',
        provided({
          device: 'android',
          keyboard: 'de-DE',
          layout: 'QWERTZ',
          include: [],
        }),
        'forks',
        true,
      ),
      project(
        'android',
        provided({device: 'android', keyboard: 'en-US', include: []}),
        'threads',
        false,
      ),
      project(
        'android-dist',
        provided({device: 'android', keyboard: 'en-US', include: []}),
        'forks',
        false,
        'dist.test.ts',
      ),
      // A project of the user's own name, merged with a provided key of theirs.
      project(
        jarProject({
          name: 'my-ios',
          device: 'ios',
          keyboard: 'ja-JP',
          include: [],
        }).test?.name as string,
        {...provided({device: 'ios', keyboard: 'ja-JP', include: []}), user: 1},
        'threads',
        true,
      ),
      project(
        'tablet',
        provided({
          device: 'ios',
          form: 'tablet',
          keyboard: 'en-US',
          include: [],
        }),
        'threads',
        true,
      ),
      project(
        'no-form',
        {thumbjar: {version: 3, device: 'ios', keyboard: 'en-US'}},
        'threads',
        true,
      ),
      project(
        'bad-form',
        {
          thumbjar: {
            version: 3,
            device: 'ios',
            keyboard: 'en-US',
            form: 'other',
          },
        },
        'threads',
        true,
      ),
      project(
        'android-form',
        {
          thumbjar: {
            version: 3,
            device: 'android',
            keyboard: 'en-US',
            form: 'phone',
          },
        },
        'threads',
        true,
      ),
      project('missing', {user: 1}, 'forks', true),
      project(
        'version-2',
        {thumbjar: {version: 2, device: 'android', keyboard: 'en-US'}},
        'forks',
        true,
      ),
      project(
        'windows',
        {thumbjar: {version: 3, device: 'windows', keyboard: 'en-US'}},
        'forks',
        true,
      ),
      project(
        'ios-layout',
        {
          thumbjar: {
            version: 3,
            device: 'ios',
            keyboard: 'en-US',
            layout: 'QWERTY',
          },
        },
        'forks',
        true,
      ),
      project(
        'keyboard-number',
        {thumbjar: {version: 3, device: 'android', keyboard: 5}},
        'threads',
        true,
      ),
      project(
        'keyboard-empty',
        {thumbjar: {version: 3, device: 'android', keyboard: ''}},
        'threads',
        true,
      ),
      project(
        'layout-number',
        {
          thumbjar: {
            version: 3,
            device: 'android',
            keyboard: 'en-US',
            layout: 7,
          },
        },
        'threads',
        true,
      ),
      // These two take their values from a global setup, below.
      project('version-bigint', null, 'threads', true),
      project('layout-cyclic', null, 'threads', true),
      project('metadata-null', {thumbjar: null}, 'threads', true),
      project('metadata-string', {thumbjar: 'android'}, 'threads', true),
      project(
        'no-version',
        {thumbjar: {device: 'android', keyboard: 'en-US'}},
        'threads',
        true,
      ),
      project(
        'no-device',
        {thumbjar: {version: 3, keyboard: 'en-US'}},
        'threads',
        true,
      ),
      project(
        'no-keyboard',
        {thumbjar: {version: 3, device: 'android'}},
        'threads',
        true,
      ),
      project(
        'layout-null',
        {
          thumbjar: {
            version: 3,
            device: 'android',
            keyboard: 'en-US',
            layout: null,
          },
        },
        'threads',
        true,
      ),
    ]
    // A config file may import `thumbjar/vitest`, but reading the project there fails, saying where it works.
    // Values the config cannot hold: JSON has no BigInt, and Vitest's config merge cannot take a cycle.
    // A global setup provides them, which Vitest sends to the workers as structured clones.
    const setup = join(directory, 'provide.ts')
    writeFileSync(
      setup,
      [
        'export default (project: {',
        '  name: string',
        '  provide: (key: string, value: unknown) => void',
        '}) => {',
        "  if (project.name === 'version-bigint') {",
        "    project.provide('thumbjar', {version: 3n, device: 'android', keyboard: 'en-US'})",
        '  } else {',
        '    const layout: Record<string, unknown> = {}',
        '    layout.self = layout',
        "    project.provide('thumbjar', {version: 3, device: 'android', keyboard: 'en-US', layout})",
        '  }',
        '}',
        '',
      ].join('\n'),
    )
    const config = join(directory, 'vitest.config.ts')
    writeFileSync(
      config,
      [
        `import {jarTarget as fromSrc} from ${JSON.stringify(sources.src)}`,
        `import {jarTarget as fromDist} from ${JSON.stringify(sources.dist)}`,
        "import {writeFileSync} from 'node:fs'",
        '',
        'const read = (jarTarget: typeof fromSrc) => {',
        '  try {',
        '    return jarTarget()',
        '  } catch (error) {',
        '    return {error: (error as Error).message}',
        '  }',
        '}',
        `writeFileSync(${JSON.stringify(join(results, 'config.json'))}, JSON.stringify({src: read(fromSrc), dist: read(fromDist)}))`,
        '',
        `const setup = ${JSON.stringify(setup)}`,
        `const projects: {test: {name: string}}[] = ${JSON.stringify(projects)}`,
        'export default {',
        '  test: {',
        '    projects: projects.map((project) =>',
        "      project.test.name in {'version-bigint': 1, 'layout-cyclic': 1}",
        '        ? {test: {...project.test, globalSetup: [setup]}}',
        '        : project,',
        '    ),',
        '  },',
        '}',
        '',
      ].join('\n'),
    )

    // Its own process, as a consumer's `vitest` is: a config loaded in this worker would see this worker's state.
    const report = join(directory, 'report.json')
    const run = await runChild(
      [
        resolve('node_modules/vitest/vitest.mjs'),
        'run',
        '--config',
        config,
        '--reporter=json',
        `--outputFile=${report}`,
      ],
      directory,
      CHILD_DEADLINE_MS,
    )
    // A child that timed out or failed says so here, before its missing report hides why.
    expect(run).toBe(0)
    {
      const read = (name: string) =>
        JSON.parse(
          readFileSync(join(results, `${name}.json`), 'utf8'),
        ) as Reading
      const reading = (target: object, mode = 'test') => ({
        moduleScope: target,
        helper: target,
        inTest: target,
        distinct: true,
        afterMutation: target,
        mode,
      })
      const outside =
        '`jarTarget()` reads the device of a `jarProject` project, in its test files; it cannot run here, outside a Vitest test file (in a config file or global setup, for example).'
      expect({
        config: JSON.parse(
          readFileSync(join(results, 'config.json'), 'utf8'),
        ) as unknown,
        run,
        passed: (
          JSON.parse(readFileSync(report, 'utf8')) as {
            numPassedTests: number
          }
        ).numPassedTests,
        readings: Object.fromEntries(
          projects.map(({test: {name}}) => [name, read(name)]),
        ),
      }).toEqual({
        config: {src: {error: outside}, dist: {error: outside}},
        run: 0,
        passed: projects.length,
        readings: {
          'android-layout': reading({
            device: 'android',
            keyboard: 'de-DE',
            layout: 'QWERTZ',
          }),
          'android': reading({device: 'android', keyboard: 'en-US'}),
          'android-dist': reading({device: 'android', keyboard: 'en-US'}),
          'my-ios': reading(
            {device: 'ios', form: 'phone', keyboard: 'ja-JP'},
            'fails',
          ),
          'tablet': reading(
            {device: 'ios', form: 'tablet', keyboard: 'en-US'},
            'fails',
          ),
          'no-form': {
            error:
              'Invalid iOS form undefined in the provided context; use phone or tablet.',
          },
          'bad-form': {
            error:
              'Invalid iOS form "other" in the provided context; use phone or tablet.',
          },
          'android-form': {
            error: 'Only iOS takes a form in the provided context.',
          },
          'missing': {
            error:
              '`jarTarget()` needs `thumbjar` in the provided context; define the project with `jarProject`.',
          },
          'version-2': {
            error:
              '`jarTarget()` read `thumbjar` metadata of version 2 in the provided context, which this thumbjar does not know; define the project with this thumbjar’s `jarProject`.',
          },
          'windows': {
            error:
              '`jarTarget()` read the device "windows" in the provided context; a `jarProject` project types on "android" or "ios".',
          },
          'ios-layout': {
            error:
              '`jarTarget()` read the layout "QWERTY" for iOS in the provided context; only an Android project takes a layout.',
          },
          'keyboard-number': {
            error:
              '`jarTarget()` read the keyboard 5 in the provided context; it must be a keyboard tag such as "en-US".',
          },
          'keyboard-empty': {
            error:
              '`jarTarget()` read the keyboard "" in the provided context; it must be a keyboard tag such as "en-US".',
          },
          'layout-number': {
            error:
              '`jarTarget()` read the layout 7 in the provided context; it must be a layout name.',
          },
          'version-bigint': {
            error:
              '`jarTarget()` read `thumbjar` metadata of version 3n in the provided context, which this thumbjar does not know; define the project with this thumbjar’s `jarProject`.',
          },
          'layout-cyclic': {
            error:
              '`jarTarget()` read the layout <ref *1> { self: [Circular *1] } in the provided context; it must be a layout name.',
          },
          'metadata-null': {
            error:
              '`jarTarget()` read `thumbjar` metadata null in the provided context; it must be an object that `jarProject` provides.',
          },
          'metadata-string': {
            error:
              '`jarTarget()` read `thumbjar` metadata "android" in the provided context; it must be an object that `jarProject` provides.',
          },
          'no-version': {
            error:
              '`jarTarget()` read `thumbjar` metadata of version undefined in the provided context, which this thumbjar does not know; define the project with this thumbjar’s `jarProject`.',
          },
          'no-device': {
            error:
              '`jarTarget()` read the device undefined in the provided context; a `jarProject` project types on "android" or "ios".',
          },
          'no-keyboard': {
            error:
              '`jarTarget()` read the keyboard undefined in the provided context; it must be a keyboard tag such as "en-US".',
          },
          'layout-null': {
            error:
              '`jarTarget()` read the layout null in the provided context; it must be a layout name.',
          },
        },
      })
    }
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
}, 60_000)
