import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {describe, expect, test, vi} from 'vitest'
import {mergeConfig} from 'vitest/config'
import {startVitest} from 'vitest/node'
import {SESSION_START_MS} from '../ios/budget.ts'
import {TESTS_FILE} from '../records.ts'
import {writeSession} from '../session.ts'
import {jarProject} from './index.ts'

test('exports the expectation helpers, `jar`, `jarProject` and `jarTarget`, no time budget helpers', async () => {
  expect(Object.keys(await import('./index.ts')).sort()).toEqual([
    'expectConversionRowGone',
    'expectFailure',
    'expectPageException',
    'jar',
    'jarProject',
    'jarTarget',
  ])
})

describe(jarProject.name, () => {
  test.each([
    [{}, 'phone', 'ios-en-US'],
    [{form: 'phone'}, 'phone', 'ios-en-US'],
    [{form: 'tablet'}, 'tablet', 'ios-tablet-en-US'],
  ] as const)('provides the iOS form for %o', (options, form, name) => {
    const project = jarProject({
      device: 'ios',
      keyboard: 'en-US',
      include: [],
      ...options,
    })
    expect(project.test?.name).toBe(name)
    expect(project.test?.provide?.thumbjar).toEqual({
      version: 3,
      device: 'ios',
      keyboard: 'en-US',
      form,
    })
  })

  test.each([
    [
      'android',
      'phone',
      'en-US',
      '`form` is for iOS projects; Android projects take none.',
    ],
    [
      'ios',
      'other',
      'en-US',
      "Unknown form \"other\". Use 'phone' or 'tablet'.",
    ],
    [
      'ios',
      'tablet',
      'ja-JP',
      "The tablet form supports only the en-US keyboard, not ja-JP. Use `--keyboard en-US` (thumbjar run) or `keyboard: 'en-US'` (jarProject), or the phone form.",
    ],
  ])('refuses %s %s %s at runtime', (device, form, keyboard, message) => {
    expect(() =>
      Reflect.apply(jarProject, undefined, [
        {device, form, keyboard, include: []},
      ]),
    ).toThrow(new Error(message))
  })

  test('treats an explicit undefined form on iOS as a phone project', () => {
    const project = Reflect.apply(jarProject, undefined, [
      {device: 'ios', keyboard: 'en-US', include: [], form: undefined},
    ]) as ReturnType<typeof jarProject>
    expect(project.test?.name).toBe('ios-en-US')
    expect(project.test?.provide?.thumbjar).toEqual({
      version: 3,
      device: 'ios',
      keyboard: 'en-US',
      form: 'phone',
    })
  })

  test('accepts an explicit undefined form on Android like any absent option', () => {
    expect(
      (
        Reflect.apply(jarProject, undefined, [
          {device: 'android', keyboard: 'en-US', include: [], form: undefined},
        ]) as ReturnType<typeof jarProject>
      ).test?.name,
    ).toBe('en-US')
  })

  test('allows device hooks the same worst-case timeout as device tests', () => {
    const project = jarProject({
      device: 'android',
      keyboard: 'en-US',
      include: ['tests/*.test.ts'],
    })
    expect({
      testTimeout: project.test?.testTimeout,
      hookTimeout: project.test?.hookTimeout,
    }).toEqual({testTimeout: 661_000, hookTimeout: 661_000})
  })

  test('leaves an iOS test time of its own after the longest session start', () => {
    const project = jarProject({
      device: 'ios',
      keyboard: 'en-US',
      include: [],
    })
    expect({
      testTimeout: project.test?.testTimeout,
      hookTimeout: project.test?.hookTimeout,
    }).toEqual({
      testTimeout: SESSION_START_MS + 300_000,
      hookTimeout: SESSION_START_MS + 300_000,
    })
  })

  test('names the project after its keyboard', () => {
    expect(
      jarProject({
        device: 'android',
        keyboard: 'en-US',
        include: [],
      }).test?.name,
    ).toEqual('en-US')
    expect(
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        include: [],
      }).test?.name,
    ).toEqual('ja-JP')
  })

  test('adds the layout to the default name', () => {
    expect(
      jarProject({
        device: 'android',
        keyboard: 'en-US',
        layout: 'dvorak',
        include: [],
      }).test?.name,
    ).toEqual('en-US-dvorak')
  })

  test('prefixes ios projects with ios-', () => {
    expect(
      jarProject({
        device: 'ios',
        keyboard: 'en-US',
        include: [],
      }).test?.name,
    ).toEqual('ios-en-US')
  })

  test('takes the project name from `name`', () => {
    expect(
      [
        jarProject({
          device: 'android',
          name: 'en-plain',
          keyboard: 'en-US',
          include: [],
        }),
        jarProject({
          device: 'ios',
          name: 'safari-en',
          keyboard: 'en-US',
          include: [],
        }),
      ].map((project) => project.test?.name),
    ).toEqual(['en-plain', 'safari-en'])
  })

  test('needs a device', () => {
    // @ts-expect-error `device` says which platform the project types on
    jarProject({
      keyboard: 'en-US',
      include: [],
    })
  })

  test('takes layout on Android only', () => {
    jarProject({
      device: 'ios',
      keyboard: 'en-US',
      // @ts-expect-error `layout` is an Android option
      layout: 'dvorak',
      include: [],
    })
    jarProject({
      device: 'android',
      keyboard: 'en-US',
      layout: 'dvorak',
      include: [],
    })
  })

  test('takes no page, which `thumbjar run --page` names', () => {
    jarProject({
      device: 'android',
      keyboard: 'en-US',
      // @ts-expect-error the page is the run's, not the project's
      page: 'editor.html',
      include: [],
    })
  })

  test('takes more setup files through mergeConfig, after its own', () => {
    jarProject({
      device: 'android',
      keyboard: 'en-US',
      include: [],
      // @ts-expect-error setup files are added with `mergeConfig`
      setupFiles: ['tests/setup.ts'],
    })
    const project = mergeConfig(
      jarProject({
        device: 'android',
        keyboard: 'en-US',
        include: [],
      }),
      {test: {setupFiles: ['tests/setup.ts']}},
    )
    expect(project.test?.setupFiles).toEqual([
      fileURLToPath(import.meta.resolve('thumbjar/vitest/setup')),
      'tests/setup.ts',
    ])
  })

  test('provides thumbjar metadata', () => {
    const project = jarProject({
      device: 'android',
      keyboard: 'ja-JP',
      include: [],
    })
    expect(project.test?.provide).toEqual({
      thumbjar: {
        version: 3,
        device: 'android',
        keyboard: 'ja-JP',
      },
    })
  })
})

test('canonicalizes a regional keyboard tag and carries its layout', () => {
  const project = jarProject({
    device: 'android',
    keyboard: 'RU-ru',
    layout: 'Русский',
    include: [],
  })
  expect(project.test?.provide?.thumbjar).toEqual({
    version: 3,
    device: 'android',
    keyboard: 'ru-RU',
    layout: 'Русский',
  })
})

test('rejects an invalid keyboard tag', () => {
  expect(() =>
    jarProject({
      device: 'android',
      keyboard: 'en_US',
      include: [],
    }),
  ).toThrow(/BCP-47/)
})

test('suggests a regional form for a regionless keyboard tag', () => {
  expect(() =>
    jarProject({
      device: 'android',
      keyboard: 'ru',
      include: [],
    }),
  ).toThrow(/ru-RU/)
})

test('rejects unsupported iOS keyboard tags', () => {
  expect(() =>
    jarProject({
      device: 'ios',
      keyboard: 'ru-RU',
      include: [],
    }),
  ).toThrow(/not supported on iOS yet/)
})

test.each(['QWERTY', 'qwerty'])(
  'uses the default Japanese path for %s',
  (layout) => {
    const project = jarProject({
      device: 'android',
      keyboard: 'ja-JP',
      layout,
      include: [],
    })
    expect(project.test?.provide?.thumbjar).not.toHaveProperty('layout')
  },
)

test.each(['12 keys', 'Godan'])(
  'rejects Japanese %s during device project configuration',
  (layout) => {
    expect(() =>
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        layout,
        include: [],
      }),
    ).toThrow(
      'thumbjar types Japanese with the romaji QWERTY layout. Drop the layout name.',
    )
  },
)

test('no module under src outside src/vitest imports Vitest', () => {
  const src = fileURLToPath(new URL('../', import.meta.url))
  // A static or dynamic import, an `import type`, a re-export or a `typeof import(…)` of `vitest` or a subpath.
  const importsVitest =
    /\b(?:from\s*|import\s*(?:\(\s*)?)['"`]vitest(?:\/[^'"`]*)?['"`]/
  const offenders = globSync('**/*.ts', {
    cwd: src,
    exclude: [
      'vitest/**',
      'fixtures/**',
      '**/*.test.ts',
      '**/*.test-support.ts',
    ],
  }).filter((file) =>
    // Comments are left out, so an `@example` may show a Vitest test and a comment can't split an import.
    importsVitest.test(
      readFileSync(join(src, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:])\/\/.*$/gm, '$1'),
    ),
  )
  expect(offenders.sort()).toEqual([])
})

test('keeps the provided context out of the built public types', () => {
  const files = globSync('dist/**/*.d.ts')
  // An empty glob would pass vacuously: the build must have run.
  expect(files).not.toEqual([])
  expect(readFileSync('dist/vitest/index.d.ts', 'utf8')).toMatch(
    /\bjarTarget\b[\s\S]*\bJarTarget\b|\bJarTarget\b[\s\S]*\bjarTarget\b/,
  )
  const offenders = files.flatMap((file) => {
    const types = readFileSync(file, 'utf8')
    return [
      ...(/declare module ['"]vitest['"]/.test(types)
        ? [`${file}: augmentation`]
        : []),
      ...(/\b(?:KeyMap|Key|Effect|ClassifiedKey|KeyPage)\b/.test(types)
        ? [`${file}: key types`]
        : []),
    ]
  })
  expect(offenders).toEqual([])
})

/** The built chunk that exports `recordOpenChain`, and the name it exports it under. */
function builtRecorder(thumbjar: string) {
  for (const file of readdirSync(join(thumbjar, 'dist'))) {
    if (!file.endsWith('.js')) {
      continue
    }
    const name = /recordOpenChain as (\w+)/.exec(
      readFileSync(join(thumbjar, 'dist', file), 'utf8'),
    )?.[1]
    if (name !== undefined) {
      return {file: `dist/${file}`, name}
    }
  }
  throw new Error('no built chunk exports recordOpenChain')
}

test.each([
  {from: 'src', entry: 'src/vitest/index.ts'},
  {from: 'dist', entry: 'dist/vitest/index.js'},
])(
  "a project's global setup and setup file load from $from, in an installed thumbjar",
  async ({entry}) => {
    // thumbjar as a consumer installs it, its own Vitest beside it. The src case resolves the package's
    // paths to their sources, as the `source` condition does.
    const directory = realpathSync(
      mkdtempSync(join(tmpdir(), 'thumbjar-adapter-')),
    )
    try {
      const thumbjar = join(directory, 'thumbjar')
      const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
        exports: Record<string, unknown>
      }
      if (entry.startsWith('src')) {
        for (const target of Object.values(manifest.exports)) {
          const paths = target as {source?: string; default?: string}
          if (paths.source !== undefined) {
            paths.default = paths.source
          }
        }
      }
      mkdirSync(join(thumbjar, 'node_modules'), {recursive: true})
      writeFileSync(join(thumbjar, 'package.json'), JSON.stringify(manifest))
      for (const tree of ['src', 'dist']) {
        cpSync(tree, join(thumbjar, tree), {
          recursive: true,
          filter: (path) => !/\.test\.ts$|\/fixtures(\/|$)/.test(path),
        })
      }
      symlinkSync(
        dirname(realpathSync('node_modules/vitest/package.json')),
        join(thumbjar, 'node_modules', 'vitest'),
      )
      const {jarProject: copied} = (await import(
        pathToFileURL(join(thumbjar, entry)).href
      )) as typeof import('./index.ts')
      const project = copied({
        device: 'android',
        keyboard: 'en-US',
        include: [],
      })
      // The device `thumbjar run` prepared, which the global setup checks the project against.
      const out = join(directory, 'out')
      mkdirSync(out)
      const session = join(out, 'thumbjar-session.json')
      writeSession(session, {
        device: 'android',
        keyboard: 'en-US',
        pageUrl: 'http://localhost:8765/editor.html',
        out,
        keyMapFile: join(out, 'thumbjar-keys.json'),
      })
      vi.stubEnv('THUMBJAR_SESSION', session)
      // Where the adapter keeps `recordOpenChain`: its source module, or the built chunk that exports it.
      const recorder = entry.startsWith('src')
        ? {file: 'src/driver.ts', name: 'recordOpenChain'}
        : builtRecorder(thumbjar)
      const root = join(directory, 'consumer')
      mkdirSync(root)
      // The global setup provides the out directory, and the setup file records the test there.
      writeFileSync(
        join(root, 'loaded.test.ts'),
        [
          "import {expect, inject, test} from 'vitest'",
          '',
          "test('runs under the adapter', () => {",
          `  expect(inject('thumbjarOutDir')).toBe(${JSON.stringify(out)})`,
          '})',
          '',
          // The adapter's own module, the one `jar` runs, records an open chain on the test.
          `import {${recorder.name} as recordOpenChain} from ${JSON.stringify(pathToFileURL(join(thumbjar, recorder.file)).href)}`,
          "test('records an open chain', (context) => {",
          "  recordOpenChain(context.task, 'probe open chain')",
          '})',
          '',
        ].join('\n'),
      )

      const exitCode = process.exitCode
      const vitest = await startVitest(
        'test',
        [],
        {
          root,
          config: false,
          watch: false,
          include: ['loaded.test.ts'],
          reporters: [],
          globalSetup: project.test?.globalSetup ?? [],
          setupFiles: project.test?.setupFiles ?? [],
          env: {THUMBJAR_SESSION: session},
        },
        {test: {provide: project.test?.provide ?? {}}},
      )
      try {
        const [module] = vitest.state.getTestModules()
        // What the setup file wrote for each test: it carries the open chain only if it shares the adapter's state.
        const records = existsSync(join(out, TESTS_FILE))
          ? readFileSync(join(out, TESTS_FILE), 'utf8')
              .trim()
              .split('\n')
              .map(
                (line) =>
                  JSON.parse(line) as {name: string; openChains?: string[]},
              )
          : []
        expect({
          from: [
            ...[project.test?.globalSetup ?? []].flat(),
            ...[project.test?.setupFiles ?? []].flat(),
          ].map((file) => file.slice(thumbjar.length + 1)),
          file: module?.state(),
          errors: module?.errors().map((error) => error.message),
          recorded: records.map((record) => record.name),
          openChains: records.flatMap((record) => record.openChains ?? []),
        }).toEqual({
          from: entry.startsWith('src')
            ? ['src/vitest/global-setup.ts', 'src/vitest/setup.ts']
            : ['dist/vitest/global-setup.js', 'dist/vitest/setup.js'],
          file: 'passed',
          errors: [],
          recorded: ['runs under the adapter', 'records an open chain'],
          openChains: ['probe open chain'],
        })
      } finally {
        await vitest.close()
        process.exitCode = exitCode
      }
    } finally {
      vi.unstubAllEnvs()
      rmSync(directory, {recursive: true, force: true})
    }
  },
  30_000,
)
