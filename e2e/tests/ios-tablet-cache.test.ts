import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {jar} from 'thumbjar/vitest'
import {expect, inject, test} from 'vitest'

const cached = inject('thumbjarOutDir') ?? 'out'
const first = join(cached, '../..')

function read(file: string, why: string): string {
  expect(existsSync(file), `${file} is missing: ${why}`).toBe(true)
  return readFileSync(file, 'utf8')
}

const noFirst = 'the first tablet run did not finish before this one'

test('Scenario: The first run walked the keyboard on the same iPad Pro 11-inch', () => {
  const verdict = JSON.parse(read(join(first, 'verdict.json'), noFirst)) as {
    tests: {project: string; ranOn?: {model?: string}}[]
  }
  const tablet = verdict.tests.find(
    (entry) => entry.project === 'ios-tablet-en-US',
  )

  expect(tablet?.ranOn?.model).toMatch(/^iPad Pro 11-inch\b/)
  const udid = read(join(first, 'sim.txt'), noFirst).match(/^udid \S+$/m)?.[0]
  expect(
    read(join(cached, 'sim.txt'), 'this was not a thumbjar run').split('\n'),
  ).toContain(udid)
  expect(read(join(first, 'phases.log'), noFirst)).toMatch(
    /iOS key map walked [1-9]\d* pages/,
  )
})

test('Scenario: Typing a digit and a symbol with the cached key map', async (context) => {
  const file = join(cached, 'phases.log')
  expect(read(file, 'this was not a thumbjar run')).toContain(
    'iOS key map loaded from cache',
  )

  const run = await jar(context).thumb.type('1?').run()
  expect(run.text).toBe('1?')
})
