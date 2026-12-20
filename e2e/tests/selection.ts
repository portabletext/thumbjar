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
  const select = {kind: 'doubleTap', at: 8, immediate: true} as const
  for (const text of keyboard === 'ja-JP'
    ? [english, '今日はいい天気です']
    : [english]) {
    const at = text === english ? 8 : 2
    for (const waitMs of [0, 1500])
      record(
        `under ${waitMs} ${text}`,
        text,
        {...select, at},
        {
          kind: 'tapPage',
          selector: '#annotate-under',
          waitMs,
        },
      )
    record(`first ${text}`, text, {kind: 'doubleTap', at: 0})
    record(`last ${text}`, text, {kind: 'doubleTap', at: text.length - 1})
    if (text !== english)
      record('Japanese middle', text, {kind: 'doubleTap', at})
  }
  record('emoji', 'hi 👍🏽 there', {kind: 'doubleTap', at: 3})
  for (const selector of ['#annotate', '#in-field'])
    record(selector, english, select, {kind: 'tapPage', selector})
  record(
    'keyboard',
    english,
    {kind: 'tap', at: 8},
    {kind: 'tapPage', selector: '#bottom-btn'},
  )
  for (const selector of ['.dup', '#nope'])
    record(selector, english, {kind: 'tapPage', selector})
}
