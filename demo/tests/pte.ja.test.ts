// The PTE page on Gboard's Japanese QWERTY layout. `npx thumbjar run tests/pte.ja.test.ts`.
import {test} from 'vitest'
import {runScenario} from './scenarios.ts'

test('Scenario: Converting kyou to 今日 twice', async (context) => {
  await runScenario(context, {
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ],
    text: ['今日今日'],
  })
})

test('Scenario: Converting kyou to 今日 after x', async (context) => {
  await runScenario(context, {
    seed: 'x',
    steps: [
      {type: 'page', action: 'caret', args: {offset: 1}},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ],
    caret: 1,
    text: ['x今日'],
  })
})
