import {describe, expect, test} from 'vitest'
import {composing} from './composition.ts'

describe(composing.name, () => {
  test('answers no for a log with no composition in it', () => {
    expect(
      composing([
        {type: 'beforeinput'},
        {type: 'input'},
        {type: 'beforeinput'},
        {type: 'input'},
      ]),
    ).toEqual(false)
  })

  test('answers yes while a composition the log never ends is open', () => {
    expect(
      composing([
        {type: 'compositionstart'},
        {type: 'compositionupdate'},
        {type: 'beforeinput'},
        {type: 'input'},
      ]),
    ).toEqual(true)
  })

  test('answers no once the composition ended', () => {
    expect(
      composing([
        {type: 'compositionstart'},
        {type: 'input'},
        {type: 'compositionend'},
      ]),
    ).toEqual(false)
  })

  test('answers on the last composition, so one that started after an earlier one ended is open', () => {
    expect(
      composing([
        {type: 'compositionstart'},
        {type: 'compositionend'},
        {type: 'compositionstart'},
      ]),
    ).toEqual(true)
  })

  test('answers no for an empty log, where nothing has been typed yet', () => {
    expect(composing([])).toEqual(false)
  })
})
