import {readFileSync} from 'node:fs'
import type {TestContext} from 'vitest'
import {expect, test} from 'vitest'
import {jar, type Jar, type Keys, type Thumb} from './index.ts'

/** A context the chain can hold without a test to report to. */
function fakeContext(): TestContext {
  return {
    signal: new AbortController().signal,
    skip: () => {},
    task: {name: 'a test'},
    onTestFinished: () => {},
  } as never
}

// The helpers a test file writes around a chain, each naming the side it takes and the side it returns.
function opened(context: TestContext, text: string): Jar {
  return jar(context).page('load', text)
}

function composing(chain: Jar, letters: string): Keys {
  return chain.thumb.keys(letters)
}

function committed(word: Keys, candidate: string): Thumb {
  return word.pick(candidate)
}

test('names a chain and its finger side in a helper', () => {
  const thumb = committed(composing(opened(fakeContext(), 'x'), 'kyou'), '今日')

  expect(typeof thumb.enter).toBe('function')
})

test('exports the chain types from the built public types', () => {
  // Vitest runs from the package root.
  const types = readFileSync('dist/index.d.ts', 'utf8')

  const exported = types
    .match(/^export \{(.+)\}/m)?.[1]
    ?.split(',')
    .map((name) => name.trim())

  expect(exported).toEqual([
    'type Jar',
    'type Json',
    'type Keys',
    'type OpenJarOptions',
    'type Run',
    'type Step',
    'type Thumb',
    'UnsupportedStepsError',
    'jar',
    'openJar',
  ])
})
