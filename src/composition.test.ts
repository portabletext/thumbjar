import {describe, expect, test} from 'vitest'
import {composing, lastComposition, trailingEnds} from './composition.ts'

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

  test('answers no once a compositionend closed it', () => {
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

  describe('with key events in the log', () => {
    const late = {type: 'compositionend', data: '', text: '今日'}
    const key = {type: 'keydown', key: 'Unidentified', keyCode: 229}
    const release = {...key, type: 'keyup', isComposing: true}
    const refused =
      "iOS closed a composition after the next step's key reached the page; thumbjar can't attribute that end"

    test('moves a release with the late end but not a release after it', () => {
      expect(
        trailingEnds([...committed, release, late, release], committed.length),
      ).toEqual(2)
    })

    test('looks past a release before the cut to find the original end', () => {
      expect(
        trailingEnds([...committed, release, late], committed.length + 1),
      ).toEqual(1)
    })

    test('still refuses a late end after a keydown and its release', () => {
      expect(() =>
        trailingEnds([...committed, key, release, late], committed.length),
      ).toThrow(refused)
    })

    test('leaves a release alone without a late end', () => {
      expect(trailingEnds([...committed, release], committed.length)).toEqual(0)
    })

    test('a composing release neither opens nor closes a composition', () => {
      expect(composing([release])).toBe(false)
      expect(composing([{type: 'compositionstart'}, release])).toBe(true)
    })

    test('counts nothing when the next step starts with a key and no late end follows it', () => {
      expect(trailingEnds([...committed, key], committed.length)).toEqual(0)
    })

    test('counts nothing for a key followed by events of its own step', () => {
      expect(
        trailingEnds(
          [...committed, key, {type: 'compositionstart'}, late],
          committed.length,
        ),
      ).toEqual(0)
    })

    test('counts the late ends before a key and leaves the key to the next step', () => {
      expect(trailingEnds([...committed, late, key], committed.length)).toEqual(
        1,
      )
    })

    test("refuses a late end behind the next step's key, which it cannot give to either step", () => {
      expect(() =>
        trailingEnds([...committed, key, late], committed.length),
      ).toThrow(new Error(refused))
    })

    test('refuses a late end behind a key after the ends it already counted', () => {
      expect(() =>
        trailingEnds([...committed, late, key, key, late], committed.length),
      ).toThrow(new Error(refused))
    })

    test('refuses a late end at the cut when a key sits between it and the end it closes again', () => {
      // A step that recorded only a key read the page before the late end arrived; the step after it
      // reads the end, with that key between it and the composition it closes.
      expect(() =>
        trailingEnds([...committed, key, late], committed.length + 1),
      ).toThrow(new Error(refused))
    })

    test('counts nothing for a key at the cut with no composition before it', () => {
      const typed = [{type: 'beforeinput'}, {type: 'input', text: '今日'}]
      expect(trailingEnds([...typed, key, late], typed.length + 1)).toEqual(0)
    })
  })
})

describe(lastComposition.name, () => {
  const composed = {
    events: [
      {type: 'compositionstart'},
      {type: 'compositionend', data: '今日', text: '今日'},
    ],
  }

  test('passes over a record of only keys after the composition', () => {
    const keys = {events: [{type: 'keydown', key: 'Enter'}]}
    expect(lastComposition([composed, keys])).toBe(composed)
  })

  test('passes over a record with no events, as a page step that only reads pushes', () => {
    expect(lastComposition([composed, {events: []}])).toBe(composed)
  })

  test('answers the later of two records that hold a composition', () => {
    const later = {events: [{type: 'keydown'}, {type: 'compositionend'}]}
    expect(lastComposition([composed, later])).toBe(later)
  })

  test('answers nothing when no record holds a composition', () => {
    expect(
      lastComposition([{events: [{type: 'keydown'}, {type: 'input'}]}]),
    ).toBeUndefined()
  })
})
