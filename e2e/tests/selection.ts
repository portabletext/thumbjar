import {appendFileSync, mkdirSync} from 'node:fs'
import {jar} from 'thumbjar/vitest'
import {test} from 'vitest'
import type {ProbeSpec} from '../../src/probe.ts'

export function selectionCases(device: string, keyboard: string) {
  const english = 'hello brave new world'
  function record(name: string, text: string, ...specs: ProbeSpec[]) {
    test(`selection ${name}`, async (context) => {
      const result: Record<string, unknown> = {
        device,
        keyboard,
        name,
        text,
        specs,
      }
      try {
        const thumb = jar(context).page('load', text)
          .thumb as import('thumbjar').Thumb & {
          probeGesture(spec: ProbeSpec): void
        }
        for (const spec of specs) thumb.probeGesture(spec)
        result.steps = (await thumb.run()).steps
      } catch (error) {
        result.error = String(error)
      }
      mkdirSync('out', {recursive: true})
      console.log('SELECTION ' + JSON.stringify(result))
      appendFileSync('out/selection.jsonl', JSON.stringify(result) + '\n')
    })
  }
  const select = {kind: 'doubleTap', at: 8} as const
  for (const text of keyboard === 'ja-JP'
    ? [english, '今日はいい天気です']
    : [english]) {
    const japanese = text !== english
    const at = japanese ? 2 : 8
    record(`double ${text}`, text, {kind: 'doubleTap', at})
    record(`triple ${text}`, text, {kind: 'tripleTap', at})
    for (const holdMs of [600, 1200])
      record(`hold ${holdMs} ${text}`, text, {
        kind: 'holdDrag',
        from: japanese ? 1 : 6,
        to: japanese ? 7 : 14,
        holdMs,
      })
  }
  if (device === 'ios') {
    record('double hold', english, {kind: 'doubleTapHoldDrag', from: 6, to: 14})
    record('more', english, select, {kind: 'tapNative', label: 'More'})
  }
  record(
    'handles',
    english,
    select,
    {kind: 'dragPoint', fromXY: 'selectionEnd', to: 20},
    {kind: 'dragPoint', fromXY: 'selectionStart', to: 0},
  )
  for (const selector of ['#annotate', '#annotate-keep'])
    record(selector, english, select, {kind: 'tapPage', selector})
  record('copy', english, select, {kind: 'tapNative', label: 'Copy'})
  record('timing', english, {...select, timing: true})
}
