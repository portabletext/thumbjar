import {dirname} from 'node:path'
import {test} from 'vitest'
import {expectConversionRowGone} from '../../vitest/jar.ts'
import {device} from './ios-simulator.ts'

const out = dirname(process.env.THUMBJAR_SESSION!)

test.fails('Scenario: A missing Japanese candidate on iOS', async (context) => {
  device.out = out
  await expectConversionRowGone(context).thumb.keys('kyou').pick('今日').run()
})
