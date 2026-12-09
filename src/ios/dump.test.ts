// Scratch diagnosis probe for #78: not for merge.
import {mkdtempSync, readdirSync, readFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, expect, test} from 'vitest'
import {dumpEvent, dumpSource, resetDump} from './dump.ts'

afterEach(() => {
  delete process.env.THUMBJAR_DUMP
  resetDump()
})

function directory(): string {
  return mkdtempSync(join(tmpdir(), 'thumbjar-dump-'))
}

test('the dump writes nothing while THUMBJAR_DUMP is unset', () => {
  const out = directory()
  delete process.env.THUMBJAR_DUMP
  resetDump()

  expect(dumpSource('<AppiumAUT/>', 'tap_space_before')).toEqual(0)
  expect(dumpEvent('tap', '1,2')).toEqual(0)

  expect(readdirSync(out)).toEqual([])
})

test('the dump writes xml and events while THUMBJAR_DUMP names a directory', () => {
  const out = directory()
  process.env.THUMBJAR_DUMP = out
  resetDump()

  expect(dumpSource('<AppiumAUT/>')).toEqual(1)
  expect(dumpEvent('tap', '1,2')).toEqual(2)
  expect(dumpSource('<key/>', 'tap_space_gaveup')).toEqual(3)

  expect(readdirSync(join(out, 'xml')).sort()).toEqual([
    '00001.xml',
    '00003-tap_space_gaveup.xml',
  ])
  expect(readFileSync(join(out, 'xml', '00001.xml'), 'utf8')).toEqual(
    '<AppiumAUT/>',
  )
  expect(
    readFileSync(join(out, 'events.txt'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' ').slice(0, -1).join(' ')),
  ).toEqual(['1 source ', '2 tap 1,2', '3 source tap_space_gaveup'])
  // Every line ends in the epoch milliseconds the event was recorded at.
  for (const line of readFileSync(join(out, 'events.txt'), 'utf8')
    .split('\n')
    .filter(Boolean)) {
    expect(Number(line.split(' ').at(-1))).toBeGreaterThan(1_700_000_000_000)
  }
  expect(existsSync(join(out, 'xml', '00002.xml'))).toEqual(false)
})
