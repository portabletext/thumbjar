import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, test} from 'vitest'
import {readPageModule} from './page-module.ts'

test('key discovery from source without a build fails telling the reader to build first', () => {
  const file = join(
    mkdtempSync(join(tmpdir(), 'thumbjar-no-dist-')),
    'dist/page.js',
  )

  expect(() => readPageModule(file)).toThrow(
    new Error(
      `Gboard key discovery serves the built thumbjar/page, and ${file} does not exist. Run \`pnpm run build\` first.`,
    ),
  )
})
