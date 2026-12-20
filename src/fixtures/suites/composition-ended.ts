import {readFileSync} from 'node:fs'
import {inject, test, vi} from 'vitest'
import {PageExceptionError} from '../../device/cdp.ts'
import {
  expectCompositionEnded,
  expectPageException,
  jar,
} from '../../vitest/index.ts'

declare module 'vitest' {
  interface ProvidedContext {
    compositionCase?: string
  }
}

const scenario = inject('compositionCase')!
const options =
  scenario === 'retry' ? {retry: 1} : scenario === 'repeats' ? {repeats: 1} : {}

test.fails(scenario, options, async (context) => {
  vi.useFakeTimers()
  const device = globalThis.gboardDevice
  device.reset()
  device.keyboard = 'ja-JP'
  device.recordEvents = true
  device.rewrittenText = 'きょう'
  device.beforeinputEvents = [
    {type: 'compositionstart', inputType: '', data: ''},
    {type: 'compositionupdate', inputType: '', data: 'きょう'},
  ]
  device.conversionDump = readFileSync(
    new URL('../ja-wrapcomposing.xml', import.meta.url),
    'utf8',
  )
  if (scenario === 'both') {
    expectPageException(context, /boom/)
  }
  const chain =
    scenario === 'undeclared' ? jar(context) : expectCompositionEnded(context)
  if (scenario === 'page exception') {
    device.pageActionErrors = [new PageExceptionError('boom')]
  }
  if (scenario === 'fault') {
    device.rejectedDumpsFrom = [1, 1]
  }
  const running =
    scenario === 'completed' || scenario === 'page exception'
      ? chain.page('load', 'foo').run()
      : chain.thumb.keys('kyou').pick('今日').run()
  await vi.runAllTimersAsync()
  await running
})
