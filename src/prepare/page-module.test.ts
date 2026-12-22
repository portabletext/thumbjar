import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, test} from 'vitest'
import {readPageModule} from './page-module.ts'

test('Gboard key discovery can import the built page module on its own', async () => {
  const url = `data:text/javascript;base64,${readPageModule().toString('base64')}`
  const page = await import(url)
  expect(typeof page.connectJar).toBe('function')
})

test('the private Gboard page from source without a build fails telling the reader to build first', () => {
  const file = join(
    mkdtempSync(join(tmpdir(), 'thumbjar-no-dist-')),
    'dist/page.js',
  )

  expect(() => readPageModule(file)).toThrow(
    new Error(
      `thumbjar's private Gboard page serves the built thumbjar/page, and ${file} does not exist. Run \`pnpm run build\` first.`,
    ),
  )
})
