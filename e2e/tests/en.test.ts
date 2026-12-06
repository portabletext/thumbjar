import {runOnDevice} from 'thumbjar'
import {expect, test} from 'vitest'

test('Scenario: Typing kyou twice into an empty field', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
    ],
  })

  // Chrome ends a plain `contenteditable` with a non-breaking space, and sometimes drops it.
  expect(run.text).toBeOneOf(['Kyou kyou ', 'Kyou kyou ', 'Kyou kyou'])
})

test('Scenario: Typing kyou twice after existing text', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'page', action: 'load', args: 'x'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
    ],
  })

  expect(run.text).toBeOneOf(['xkyou kyou ', 'xkyou kyou ', 'xkyou kyou'])
})

test('Scenario: Typing symbols and letters as text', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: '# **bold** (x)!', commit: 'none'}],
  })

  // Chrome keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll('\u00a0', ' ')).toEqual('# **bold** (x)!')
})

test('Scenario: Typing Hello. world ABC as text in its case, after a sentence where Gboard capitalises by itself and across consecutive capitals', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: 'Hello. world ABC', commit: 'none'}],
  })

  // Space after `.` leaves the symbol page by itself, and a Space typed first on it does not.
  expect(run.text?.replaceAll('\u00a0', ' ')).toEqual('Hello. world ABC')
})

test('Scenario: Typing hello as text at the start of an empty field, where Gboard capitalises by itself', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: 'hello', commit: 'none'}],
  })

  expect(run.text).toEqual('hello')
})

test('Scenario: Typing =€ from Gboard symbol pages', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: '=€', commit: 'none'}],
  })
  expect(run.text).toBe('=€')
})
