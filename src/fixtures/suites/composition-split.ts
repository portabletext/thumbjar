import {readFileSync} from 'node:fs'
import {expect, inject, test, vi} from 'vitest'
import {PageExceptionError} from '../../device/cdp.ts'
import {openJar} from '../../open-jar.ts'
import {
  expectConversionRowGone,
  expectFailure,
  expectPageException,
  jar,
} from '../../vitest/index.ts'
import probe from '../ja-split.json' with {type: 'json'}

const scenario = inject('compositionCase')!
const ordinary = ['normal', 'caught', 'outside', 'core'].includes(scenario)
const runTest = ordinary ? test : test.fails
const options =
  scenario === 'retry' ? {retry: 1} : scenario === 'repeats' ? {repeats: 1} : {}
runTest(scenario, options, async (context) => {
  vi.useFakeTimers()
  const device = globalThis.gboardDevice
  device.reset()
  device.keyboard = 'ja-JP'
  const gone = scenario === 'gone' || scenario === 'expected split'
  device.conversionDump = readFileSync(
    new URL(`../ja-${gone ? 'wrapcomposing' : 'split'}.xml`, import.meta.url),
    'utf8',
  )
  let reads = 0
  device.snapshot = () => {
    if (!device.composing) {
      return {text: 'foo', events: []}
    }
    if (device.composing.length < 4) {
      return probe.after2
    }
    if (++reads === 3 && scenario === 'late exception') {
      throw new PageExceptionError('boom')
    }
    return {
      text: probe.wrap.composing4.text,
      events: [...probe.after2.events, ...probe.wrap.composing4.events],
    }
  }
  if (scenario === 'mix page') {
    expectPageException(context, /boom/)
  }
  if (scenario === 'mix gone') {
    expectConversionRowGone(context)
  }
  if (scenario === 'twice' || scenario === 'caught misuse') {
    expectFailure(context, {kind: 'composition-split'})
  }
  if (scenario === 'caught misuse') {
    expect(() => expectConversionRowGone(context)).toThrow()
    context.skip('after misuse')
  }
  const chain =
    scenario === 'core'
      ? openJar({name: scenario})
      : ['normal', 'caught', 'undeclared', 'caught skip'].includes(scenario)
        ? jar(context)
        : scenario === 'gone' || scenario === 'expected gone'
          ? expectFailure(context, {kind: 'conversion-row-gone'})
          : scenario === 'page' || scenario === 'expected page'
            ? expectFailure(context, {kind: 'page-exception', message: /BOOM/i})
            : expectFailure(context, {kind: 'composition-split'})
  if (scenario === 'skip') {
    context.skip('no call')
  }
  if (scenario === 'page') {
    device.pageActionErrors = [new PageExceptionError('boom')]
  }
  const running =
    scenario === 'completed'
      ? chain.page('load', 'foo').run()
      : chain.thumb
          .keys('kyo')
          .page('wrapComposing')
          .thumb.keys(gone ? '' : 'u')
          .pick('今日')
          .run()
  if (scenario === 'core') {
    const caught = running.catch(() => {})
    await vi.runAllTimersAsync()
    await caught
    expect(device.attempt).toBe(1)
    return
  }
  await vi.runAllTimersAsync()
  if (scenario === 'unawaited') {
    return
  }
  if (['caught', 'caught skip', 'later'].includes(scenario)) {
    await running.catch(() => {})
    if (scenario === 'caught skip') {
      context.skip('after split')
    }
    if (scenario === 'later') {
      const later = jar(context).page('load', 'foo').run()
      await vi.runAllTimersAsync()
      await later
      throw new Error('later failure')
    }
    return
  }
  await running
})
