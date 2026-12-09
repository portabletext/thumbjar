// Scratch diagnosis probe for thumbjar#78: not for merge. The en tests of the Mac proof (proof7.sh), where
// "keys still type" fails in src/ios/typing.ts at `tap('space')`.
// thumbjar-test-count: 2
import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('iOS proof: type with capitals, digits and symbols', async (context) => {
  const run = await jar(context).thumb.type('Hi, A&B 1+2=3!').run()

  expect(run.text?.replaceAll(' ', ' ')).toEqual('Hi, A&B 1+2=3!')
})

test('iOS proof: keys still type', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('kyou')
    .space()
    .run()

  expect(run.text?.replaceAll(' ', ' ')).toMatch(/^x ?[kK]you ?$/)
})
