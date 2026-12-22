import {dirname} from 'node:path'
import {inject, test} from 'vitest'
import {expectConversionRowGone, expectFailure} from '../../vitest/jar.ts'
import {device} from './ios-simulator.ts'

const out = dirname(process.env.THUMBJAR_SESSION!)

test.fails('Scenario: A missing Japanese candidate on iOS', async (context) => {
  device.out = out
  if (inject('compositionCase') === 'split') {
    await expectFailure(context, {kind: 'composition-split'})
      .thumb.keys('kyo')
      .page('wrapComposing')
      .thumb.keys('u')
      .pick('今日')
      .run()
    return
  }
  await expectConversionRowGone(context).thumb.keys('kyou').pick('今日').run()
})
