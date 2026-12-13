import {describe, expect, test} from 'vitest'
import {composing, trailingEnds} from './composition.ts'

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

describe(trailingEnds.name, () => {
  /** A log that ends with the `compositionend` a candidate pick committed a word with. */
  const committed = [
    {type: 'compositionstart'},
    {type: 'input'},
    {type: 'compositionend', data: '今日', text: '今日'},
  ]

  test('counts an empty end that closes the composition again without changing the text', () => {
    expect(
      trailingEnds(
        [...committed, {type: 'compositionend', data: '', text: '今日'}],
        committed.length,
      ),
    ).toEqual(1)
  })

  test('counts every empty end in a row, so none of them is left for the next step', () => {
    expect(
      trailingEnds(
        [
          ...committed,
          {type: 'compositionend', data: '', text: '今日'},
          {type: 'compositionend', data: '', text: '今日'},
        ],
        committed.length,
      ),
    ).toEqual(2)
  })

  test('counts nothing at the end of the log, where the next step has recorded nothing yet', () => {
    expect(trailingEnds(committed, committed.length)).toEqual(0)
  })

  test('counts nothing for an end that commits a word of its own', () => {
    expect(
      trailingEnds(
        [...committed, {type: 'compositionend', data: '日', text: '今日日'}],
        committed.length,
      ),
    ).toEqual(0)
  })

  test('counts nothing for an empty end that changed the field, which took the word back', () => {
    expect(
      trailingEnds(
        [...committed, {type: 'compositionend', data: '', text: ''}],
        committed.length,
      ),
    ).toEqual(0)
  })

  test('counts nothing when the next step opened a composition of its own', () => {
    expect(
      trailingEnds(
        [...committed, {type: 'compositionstart'}],
        committed.length,
      ),
    ).toEqual(0)
  })

  test('counts nothing after an event that closed no composition, so only a double end is read', () => {
    const typed = [{type: 'beforeinput'}, {type: 'input', text: 'foo'}]
    expect(
      trailingEnds(
        [...typed, {type: 'compositionend', data: '', text: 'foo'}],
        typed.length,
      ),
    ).toEqual(0)
  })

  test('counts nothing at the start of the log, where no step came before', () => {
    expect(
      trailingEnds([{type: 'compositionend', data: '', text: ''}], 0),
    ).toEqual(0)
  })
})
