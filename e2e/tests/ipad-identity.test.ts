// SCRATCH iPad probe: what Safari reports about itself, read before any typing.
import {writeFileSync, mkdirSync} from 'node:fs'
import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'

test('Probe: Safari identity', async (context) => {
  const run = await jar(context).page('identity').run()
  console.log(`IPAD_IDENTITY ${run.text}`)
  mkdirSync('out', {recursive: true})
  writeFileSync('out/identity.json', run.text ?? 'null')
  expect(run.text).toBeTruthy()
})
