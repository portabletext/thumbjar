import {globSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, test} from 'vitest'
import {mergeConfig} from 'vitest/config'
import {SESSION_START_MS} from '../ios/budget.ts'
import {jarProject} from './index.ts'

test('exports only `jarProject`, no time budget helpers', async () => {
  expect(Object.keys(await import('./index.ts'))).toEqual(['jarProject'])
})

describe(jarProject.name, () => {
  test('allows device hooks the same worst-case timeout as device tests', () => {
    const project = jarProject({
      device: 'android',
      keyboard: 'en-US',
      page: 'editor.html',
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
      page: 'editor.html',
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
        page: 'editor.html',
        include: [],
      }).test?.name,
    ).toEqual('en-US')
    expect(
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        page: 'editor.html',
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
        page: 'editor.html',
        include: [],
      }).test?.name,
    ).toEqual('en-US-dvorak')
  })

  test('prefixes ios projects with ios-', () => {
    expect(
      jarProject({
        device: 'ios',
        keyboard: 'en-US',
        page: 'editor.html',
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
          page: 'plain.html',
          include: [],
        }),
        jarProject({
          device: 'ios',
          name: 'safari-en',
          keyboard: 'en-US',
          page: 'editor.html',
          include: [],
        }),
      ].map((project) => project.test?.name),
    ).toEqual(['en-plain', 'safari-en'])
  })

  test('needs a device', () => {
    // @ts-expect-error `device` says which platform the project types on
    jarProject({
      keyboard: 'en-US',
      page: 'editor.html',
      include: [],
    })
  })

  test('takes layout on Android only', () => {
    jarProject({
      device: 'ios',
      keyboard: 'en-US',
      // @ts-expect-error `layout` is an Android option
      layout: 'dvorak',
      page: 'editor.html',
      include: [],
    })
    jarProject({
      device: 'android',
      keyboard: 'en-US',
      layout: 'dvorak',
      page: 'editor.html',
      include: [],
    })
  })

  test('takes more setup files through mergeConfig, after its own', () => {
    jarProject({
      device: 'android',
      keyboard: 'en-US',
      page: 'editor.html',
      include: [],
      // @ts-expect-error setup files are added with `mergeConfig`
      setupFiles: ['tests/setup.ts'],
    })
    const project = mergeConfig(
      jarProject({
        device: 'android',
        keyboard: 'en-US',
        page: 'editor.html',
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
      page: 'dist/index.html',
      include: [],
    })
    expect(project.test?.provide).toEqual({
      thumbjar: {
        version: 2,
        device: 'android',
        keyboard: 'ja-JP',
        page: 'dist/index.html',
      },
    })
  })
})

test('canonicalizes a regional keyboard tag and carries its layout', () => {
  const project = jarProject({
    device: 'android',
    keyboard: 'RU-ru',
    layout: 'Русский',
    page: 'editor.html',
    include: [],
  })
  expect(project.test?.provide?.thumbjar).toEqual({
    version: 2,
    device: 'android',
    keyboard: 'ru-RU',
    layout: 'Русский',
    page: 'editor.html',
  })
})

test('rejects an invalid keyboard tag', () => {
  expect(() =>
    jarProject({
      device: 'android',
      keyboard: 'en_US',
      page: 'editor.html',
      include: [],
    }),
  ).toThrow(/BCP-47/)
})

test('suggests a regional form for a regionless keyboard tag', () => {
  expect(() =>
    jarProject({
      device: 'android',
      keyboard: 'ru',
      page: 'editor.html',
      include: [],
    }),
  ).toThrow(/ru-RU/)
})

test('rejects unsupported iOS keyboard tags', () => {
  expect(() =>
    jarProject({
      device: 'ios',
      keyboard: 'ru-RU',
      page: 'editor.html',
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
      page: 'editor.html',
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
        page: 'editor.html',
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
  const offenders = globSync('dist/**/*.d.ts').flatMap((file) => {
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
