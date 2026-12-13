import {describe, expect, test} from 'vitest'
import {runSteps} from '../../run-steps.test-support.ts'
import type {Step} from '../../steps.ts'

const options: Step[] = [
  {type: 'page', name: 'load', args: 'foo'},
  {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
]

let release: () => void
const released = new Promise<void>((resolve) => {
  release = resolve
})

describe.concurrent('first suite', () => {
  test.fails('Scenario: First type', {concurrent: false}, async (context) => {
    await released
    const typed = await runSteps(context, options)

    expect(typed.text).toEqual('bar')
  })
})

describe.concurrent('second suite', () => {
  test.fails('Scenario: Second type', {concurrent: false}, async (context) => {
    release()
    const typed = await runSteps(context, options)

    expect(typed.text).toEqual('bar')
  })
})
