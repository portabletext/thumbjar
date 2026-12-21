import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {jar} from 'thumbjar/vitest'
import {expect, inject, test} from 'vitest'

const cached = inject('thumbjarOutDir') ?? 'out'
const first = join(cached, '../..')

test('Scenario: The first run walked the keyboard on the same iPad Pro 11-inch', () => {
  const verdict = JSON.parse(
    readFileSync(join(first, 'verdict.json'), 'utf8'),
  ) as {
    tests: {project: string; ranOn?: {model?: string}}[]
  }
  const tablet = verdict.tests.find(
    (entry) => entry.project === 'ios-tablet-en-US',
  )

  expect(tablet?.ranOn?.model).toMatch(/^iPad Pro 11-inch\b/)
  const udid = readFileSync(join(first, 'sim.txt'), 'utf8').match(
    /^udid \S+$/m,
  )?.[0]
  expect(readFileSync(join(cached, 'sim.txt'), 'utf8').split('\n')).toContain(
    udid,
  )
  expect(readFileSync(join(first, 'phases.log'), 'utf8')).toMatch(
    /iOS key map walked [1-9]\d* pages/,
  )
})

test('Scenario: Typing a digit and a symbol with the cached key map', async (context) => {
  const file = join(cached, 'phases.log')
  expect(readFileSync(file, 'utf8')).toContain('iOS key map loaded from cache')

  const run = await jar(context).thumb.type('1?').run()
  expect(run.text).toBe('1?')
})
