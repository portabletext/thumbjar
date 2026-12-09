// Scratch diagnosis probe for thumbjar#78: not for merge. The ja tests of the Mac proof (proof7.sh). The
// cold legs usually fail before any of them, in the key map walk's 確定 check (src/ios/key-map.ts).
//
// There is no test here for what 半角空白 types. That label shows on Romaji's capitals, and a `type` step
// cannot route there: `unsupportedText` rejects every letter on a composing keyboard, so no step reaches
// the capitals, and `typeIosText` reads the space key on the page already on screen rather than routing to
// it. The walk does visit the capitals and the dump records every source it read there, so the leg's
// summary reports each space label it saw, with its page, and every space tap.
// thumbjar-test-count: 3
import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('iOS proof: Romaji selected and converting kyou', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('kyou')
    .pick('今日')
    .run()

  expect(run.text).toEqual('x今日')
})

test('iOS proof: type digits and symbols on Romaji', async (context) => {
  const run = await jar(context).thumb.type('1+2=3').run()

  expect(run.text).toEqual('1+2=3')
})

test('iOS proof: type a space on Romaji', async (context) => {
  const run = await jar(context).thumb.type('1 2').run()

  expect(run.text?.replaceAll(' ', ' ')).toEqual('1 2')
})
