import {readFileSync} from 'node:fs'
import {inject, test, vi} from 'vitest'
import {PageExceptionError} from '../../device/cdp.ts'
import {
  expectConversionRowGone,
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

const runTest =
  scenario === 'normal' ||
  scenario === 'caught' ||
  scenario === 'outside test.fails'
    ? test
    : test.fails
runTest(scenario, options, async (context) => {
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
    scenario === 'undeclared' || scenario === 'normal' || scenario === 'caught'
      ? jar(context)
      : expectConversionRowGone(context)
  if (scenario === 'skipped') {
    context.skip('no call')
  }
  if (scenario === 'page exception') {
    device.pageActionErrors = [new PageExceptionError('boom')]
  }
  if (scenario === 'fault') {
    device.rejectedDumpsFrom = [1, 1]
  }
  const running =
    scenario === 'completed' ||
    scenario === 'page exception' ||
    scenario === 'skip after completion'
      ? chain.page('load', 'foo').run()
      : chain.thumb
          .keys('kyou')
          .page('wrapComposing')
          .thumb.keys('')
          .pick('今日')
          .run()
  await vi.runAllTimersAsync()
  if (scenario === 'not last') {
    await running.catch(() => {})
    const next = jar(context).thumb.enter().run()
    await vi.runAllTimersAsync()
    await next
    throw new Error('another failure')
  }
  if (scenario === 'caught') {
    await running.catch(() => {})
    return
  }
  await running
  if (scenario === 'skip after completion') {
    context.skip('after completion')
  }
})
