import {describe, expect, test} from 'vitest'
import {deviceProject} from './index.ts'

describe(deviceProject.name, () => {
  test('allows device hooks the same worst-case timeout as device tests', () => {
    const project = deviceProject({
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
      deviceProject({keyboard: 'en', page: 'editor.html', include: []}).test
        ?.name,
    ).toEqual('en')
    expect(
      deviceProject({keyboard: 'ja', page: 'editor.html', include: []}).test
        ?.name,
    ).toEqual('ja')
  })

  test('prefixes ios projects with ios-', () => {
    expect(
      deviceProject({
        device: 'ios',
        keyboard: 'en',
        page: 'editor.html',
        include: [],
      }).test?.name,
    ).toEqual('ios-en')
  })

  test('provides thumbjar metadata', () => {
    const project = deviceProject({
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
