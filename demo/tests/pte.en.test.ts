// The PTE page on Gboard's English layout, with Markdown shortcuts on. `npx thumbjar run tests/pte.en.test.ts`.
import {expect, test} from 'vitest'
import {runScenario, word} from './scenarios.ts'

test('Scenario: Typing # and a word makes a heading', async (context) => {
  await runScenario(context, {
    steps: [{type: 'compose', text: '# hello'}],
    blocks: [{style: 'h1', listItem: null, text: word('hello')}],
  })
})

test('Scenario: Typing - and a word makes a bullet list item', async (context) => {
  await runScenario(context, {
    steps: [{type: 'compose', text: '- hello'}],
    blocks: [{style: 'normal', listItem: 'bullet', text: word('hello')}],
  })
})

// Left uncommitted, so no Space follows the closing `**` in a span of its own.
test('Scenario: Typing **bold** makes the word bold', async (context) => {
  await runScenario(context, {
    steps: [{type: 'compose', text: '**bold**', commit: 'none'}],
    blocks: [
      {
        style: 'normal',
        listItem: null,
        text: expect.stringMatching(/^bold$/i),
        spans: [{text: expect.stringMatching(/^bold$/i), marks: ['strong']}],
      },
    ],
  })
})

// `Read docs`, where `docs` is a link. Whether the word joins the link has no expected answer: the result is the data.
test('Scenario: Typing a word after a link', async (context) => {
  await runScenario(context, {
    seed: 'link',
    steps: [
      {type: 'page', action: 'caret', args: {offset: 9}},
      {type: 'compose', letters: 'more', commit: 'space'},
    ],
    caret: 9,
  })
})

test('Scenario: Pressing Enter in the middle of a word', async (context) => {
  await runScenario(context, {
    seed: 'word',
    steps: [
      {type: 'page', action: 'caret', args: {offset: 5}},
      {type: 'enter'},
    ],
    caret: 5,
    text: ['hello\nworld'],
  })
})

// `plain ` + bold `bold` + ` plain`, caret after `bold`.
test('Scenario: Backspacing twice after bold', async (context) => {
  await runScenario(context, {
    seed: 'bold',
    steps: [
      {type: 'page', action: 'caret', args: {offset: 10}},
      {type: 'backspace', times: 2},
    ],
    caret: 10,
    text: ['plain bo plain'],
  })
})

// Autocorrect: no expected text, the result is the data.
test('Scenario: Typing teh and space', async (context) => {
  await runScenario(context, {
    steps: [{type: 'compose', letters: 'teh', commit: 'space'}],
  })
})
