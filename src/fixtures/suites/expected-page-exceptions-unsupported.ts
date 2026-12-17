import {test} from 'vitest'
import {expectPageException} from '../../vitest/jar.ts'

// A valid declaration whose call is skipped for a case the keyboard cannot drive: the call observed nothing,
// so the declaration is `not run` and the file passes.

test.fails('Scenario: A declared case the keyboard cannot drive', async (context) => {
  await expectPageException(context, /getSnapshot failed/)
    .thumb.keys('kyou')
    .pick('今日')
    .run()
})
