import {fileURLToPath} from 'node:url'
import {describe, expect, test} from 'vitest'
import {mergeConfig} from 'vitest/config'
import {jarProject} from './index.ts'

test('exports only `jarProject`, no time budget helpers', async () => {
  expect(Object.keys(await import('./index.ts'))).toEqual(['jarProject'])
})

describe(jarProject.name, () => {
  test('allows device hooks the same worst-case timeout as device tests', () => {
    const project = jarProject({
      keyboard: 'en',
      page: 'editor.html',
      include: ['tests/*.test.ts'],
    })
    expect({
      testTimeout: project.test?.testTimeout,
      hookTimeout: project.test?.hookTimeout,
    }).toEqual({testTimeout: 661_000, hookTimeout: 661_000})
  })

  test('names the project after its keyboard', () => {
    expect(
      jarProject({keyboard: 'en', page: 'editor.html', include: []}).test?.name,
    ).toEqual('en')
    expect(
      jarProject({keyboard: 'ja', page: 'editor.html', include: []}).test?.name,
    ).toEqual('ja')
  })

  test('adds the layout to the default name', () => {
    expect(
      jarProject({
        keyboard: 'en',
        layout: 'dvorak',
        page: 'editor.html',
        include: [],
      }).test?.name,
    ).toEqual('en-dvorak')
  })

  test('prefixes ios projects with ios-', () => {
    expect(
      jarProject({
        device: 'ios',
        keyboard: 'en',
        page: 'editor.html',
        include: [],
      }).test?.name,
    ).toEqual('ios-en')
  })

  test('takes the project name from `name`', () => {
    expect(
      [
        jarProject({
          name: 'en-plain',
          keyboard: 'en',
          page: 'plain.html',
          include: [],
        }),
        jarProject({
          device: 'ios',
          name: 'safari-en',
          keyboard: 'en',
          page: 'editor.html',
          include: [],
        }),
      ].map((project) => project.test?.name),
    ).toEqual(['en-plain', 'safari-en'])
  })

  test('takes layout on Android only', () => {
    jarProject({
      device: 'ios',
      keyboard: 'en',
      // @ts-expect-error `layout` is an Android option
      layout: 'dvorak',
      page: 'editor.html',
      include: [],
    })
    jarProject({
      device: 'android',
      keyboard: 'en',
      layout: 'dvorak',
      page: 'editor.html',
      include: [],
    })
  })

  test('takes more setup files through mergeConfig, after its own', () => {
    jarProject({
      keyboard: 'en',
      page: 'editor.html',
      include: [],
      // @ts-expect-error setup files are added with `mergeConfig`
      setupFiles: ['tests/setup.ts'],
    })
    const project = mergeConfig(
      jarProject({keyboard: 'en', page: 'editor.html', include: []}),
      {test: {setupFiles: ['tests/setup.ts']}},
    )
    expect(project.test?.setupFiles).toEqual([
      fileURLToPath(import.meta.resolve('thumbjar/vitest/setup')),
      'tests/setup.ts',
    ])
  })

  test('provides thumbjar metadata', () => {
    const project = jarProject({
      keyboard: 'ja',
      page: 'dist/index.html',
      include: [],
    })
    expect(project.test?.provide).toEqual({
      thumbjar: {
        version: 2,
        device: 'android',
        keyboard: 'ja',
        page: 'dist/index.html',
      },
    })
  })
})
