import {describe, expect, test} from 'vitest'
import {assertStepsWellFormed} from './step-shape.ts'
import type {Step} from './steps.ts'

/** The message `steps` fails with, or `undefined` when every step is well formed. */
function malformedReason(steps: Step[]): string | undefined {
  try {
    assertStepsWellFormed(steps)
    return undefined
  } catch (error) {
    return (error as Error).message
  }
}

/** The message one `step` fails with, as the only step of a case. */
function reasonOf(step: Step): string | undefined {
  return malformedReason([step])
}

describe(assertStepsWellFormed.name, () => {
  test('a case whose every step is well formed passes', () => {
    expect(
      malformedReason([
        {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        {type: 'compose', letters: 'foo', commit: 'space'},
        {type: 'compose', letters: '', commit: 'none'},
        {type: 'type', text: 'Hello, World!'},
        {type: 'enter'},
        {type: 'backspace'},
        {type: 'backspace', times: 3},
        {type: 'page', name: 'load'},
        {type: 'page', name: 'load', args: {text: 'x'}},
        {type: 'tapCaret'},
        {type: 'tap', at: 0},
        {type: 'longPress', at: 8},
        {type: 'doubleTap', at: 8},
        {type: 'tapPage', selector: '#annotate'},
      ]),
    ).toEqual(undefined)
  })

  test('a value that is not a step, and a step type this release does not have, are named by position alone', () => {
    expect(
      [null, undefined, [], 1, true, 'compose', {type: 'moveCaret'}].map(
        (step) => reasonOf(step as never),
      ),
    ).toEqual([
      'Malformed step 1: None is not a step',
      'Malformed step 1: None is not a step',
      'Malformed step 1: unknown step type None',
      'Malformed step 1: 1 is not a step',
      'Malformed step 1: True is not a step',
      "Malformed step 1: 'compose' is not a step",
      "Malformed step 1: unknown step type 'moveCaret'",
    ])
  })

  test('double taps need a grapheme index and page taps need a selector string', () => {
    expect(reasonOf({type: 'doubleTap', at: -1})).toContain('not the index')
    expect(reasonOf({type: 'tapPage', selector: 3} as never)).toContain(
      'not a string',
    )
  })

  test('a tapCaret step takes no field, and a misspelt one is an unknown type', () => {
    expect([
      reasonOf({type: 'tapCaret'}),
      reasonOf({type: 'tapCaret', at: 3} as never),
      reasonOf({type: 'tapcaret'} as never),
      malformedReason([{type: 'tapCaret'}, {type: 'backspace', times: 0}]),
    ]).toEqual([
      undefined,
      undefined,
      "Malformed step 1: unknown step type 'tapcaret'",
      'Malformed step 2 (backspace): `times` is 0, not a positive integer',
    ])
  })

  test('a tap or a long press needs `at`, the index of a grapheme: an integer from 0', () => {
    expect(
      [
        {type: 'tap'},
        {type: 'tap', at: -1},
        {type: 'tap', at: 1.5},
        {type: 'tap', at: '3'},
        {type: 'longPress', at: Number.NaN},
        {type: 'longPress', at: null},
        {type: 'longpress', at: 1},
      ].map((step) => reasonOf(step as never)),
    ).toEqual([
      'Malformed step 1 (tap): `at` is None, not the index of a grapheme, an integer from 0',
      'Malformed step 1 (tap): `at` is -1, not the index of a grapheme, an integer from 0',
      'Malformed step 1 (tap): `at` is 1.5, not the index of a grapheme, an integer from 0',
      "Malformed step 1 (tap): `at` is '3', not the index of a grapheme, an integer from 0",
      'Malformed step 1 (longPress): `at` is NaN, not the index of a grapheme, an integer from 0',
      'Malformed step 1 (longPress): `at` is None, not the index of a grapheme, an integer from 0',
      "Malformed step 1: unknown step type 'longpress'",
    ])
  })

  test('a step in a shape an earlier release had is named with the field it needs now', () => {
    expect(
      [
        {type: 'compose', text: 'foo'},
        {type: 'compose', text: 'foo', commit: 'none'},
        {type: 'page', action: 'load'},
      ].map((step) => reasonOf(step as never)),
    ).toEqual([
      'Malformed step 1 (compose): a `compose` step taps `letters`, and a `type` step types `text`',
      'Malformed step 1 (compose): a `compose` step taps `letters`, and a `type` step types `text`',
      'Malformed step 1 (page): a `page` step needs a nonempty action `name`',
    ])
  })

  test('a compose step taps `letters` and ends with a `commit`', () => {
    expect(
      [
        {type: 'compose', letters: 'kyou'},
        {type: 'compose', letters: null, commit: 'space'},
        {type: 'compose', letters: 'kyou', commit: 'enter'},
        {type: 'compose', letters: 'kyou', commit: {word: '今日'}},
      ].map((step) => reasonOf(step as never)),
    ).toEqual([
      "Malformed step 1 (compose): a `compose` step needs a `commit`: {candidate}, 'space' or 'none'",
      'Malformed step 1 (compose): `letters` is None, not a string',
      "Malformed step 1 (compose): unknown commit 'enter'",
      "Malformed step 1 (compose): unknown commit {'word': '今日'}",
    ])
  })

  test('`text` or `letters` that is not a string is malformed', () => {
    expect([
      reasonOf({type: 'type', text: ['foo']} as never),
      reasonOf({type: 'compose', letters: ['foo'], commit: 'space'} as never),
    ]).toEqual([
      "Malformed step 1 (type): `text` is ['foo'], not a string",
      "Malformed step 1 (compose): `letters` is ['foo'], not a string",
    ])
  })

  test('a commit that is null, an array or not an object is malformed', () => {
    expect(
      [null, [], 1, true, {candidate: 1}].map((commit) =>
        reasonOf({type: 'compose', letters: 'kyou', commit} as never),
      ),
    ).toEqual([
      'Malformed step 1 (compose): unknown commit None',
      'Malformed step 1 (compose): unknown commit []',
      'Malformed step 1 (compose): unknown commit 1',
      'Malformed step 1 (compose): unknown commit True',
      "Malformed step 1 (compose): unknown commit {'candidate': 1}",
    ])
  })

  test('`letters` names keys by their lowercase letter, and other text goes to `.type(text)`', () => {
    expect(
      ['Hello', 'K', '💥', 'привет', 'foo bar', 'kyo-u'].map((letters) =>
        reasonOf({type: 'compose', letters, commit: 'space'}),
      ),
    ).toEqual([
      "Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and 'H' is not one, so pass that text to `.type(text)`",
      "Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and 'K' is not one, so pass that text to `.type(text)`",
      "Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and '💥' is not one, so pass that text to `.type(text)`",
      "Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and 'п' is not one, so pass that text to `.type(text)`",
      "Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and ' ' is not one, so pass that text to `.type(text)`",
      "Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and '-' is not one, so pass that text to `.type(text)`",
    ])
  })

  test('a type step types a string, and a backspace step taps Delete a positive whole number of times', () => {
    expect([
      reasonOf({type: 'type', text: null} as never),
      ...[0, -1, 1.5, Infinity, NaN, '2'].map((times) =>
        reasonOf({type: 'backspace', times} as never),
      ),
    ]).toEqual([
      'Malformed step 1 (type): `text` is None, not a string',
      'Malformed step 1 (backspace): `times` is 0, not a positive integer',
      'Malformed step 1 (backspace): `times` is -1, not a positive integer',
      'Malformed step 1 (backspace): `times` is 1.5, not a positive integer',
      'Malformed step 1 (backspace): `times` is Infinity, not a positive integer',
      'Malformed step 1 (backspace): `times` is NaN, not a positive integer',
      "Malformed step 1 (backspace): `times` is '2', not a positive integer",
    ])
  })

  test('a page step names its action in a nonempty `name`', () => {
    expect(
      [
        {type: 'page', name: ''},
        {type: 'page', name: 42},
      ].map((step) => reasonOf(step as never)),
    ).toEqual([
      'Malformed step 1 (page): a `page` step needs a nonempty action `name`',
      'Malformed step 1 (page): a `page` step needs a nonempty action `name`',
    ])
  })

  test('every malformed step of a case is named, by its position and its type, and an empty slot is a step', () => {
    const steps = new Array<Step>(5)
    steps[1] = {type: 'enter'}
    steps[2] = {type: 'backspace', times: 0}
    steps[3] = {type: 'compose', letters: 'Hello', commit: 'space'}
    steps[4] = {type: 'page', name: ''}

    expect(malformedReason(steps)).toEqual(
      "Malformed step 1: None is not a step; step 3 (backspace): `times` is 0, not a positive integer; step 4 (compose): `letters` names keys by their lowercase letter a to z, and 'H' is not one, so pass that text to `.type(text)`; step 5 (page): a `page` step needs a nonempty action `name`",
    )
  })
})
