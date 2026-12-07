import {describe, expect, test} from 'vitest'
import type {Step} from '../steps.ts'
import {unsupportedNote, unsupportedReason} from './support.ts'

describe(unsupportedReason.name, () => {
  test('a compose step needs a commit, and a type step needs its text', () => {
    expect([
      // @ts-expect-error `commit` is required
      unsupportedReason({type: 'compose', letters: 'kyou'}, 'ja-JP'),
      unsupportedReason({type: 'type', text: 'Hello'}, 'en-US'),
      unsupportedReason({type: 'type', text: null} as never, 'en-US'),
      unsupportedReason({type: 'type', text: '今日'}, 'ja-JP'),
      unsupportedReason(
        // @ts-expect-error `text` belongs to the `type` step
        {type: 'compose', text: 'foo', commit: 'none'},
        'en-US',
      ),
    ]).toEqual([
      "a `compose` step needs a `commit`: {candidate}, 'space' or 'none'",
      undefined,
      '`text` is None, not a string',
      'Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
      'a `compose` step taps `letters`, and a `type` step types `text`',
    ])
  })

  test('a page step names its action in `name`', () => {
    expect([
      unsupportedReason({type: 'page', name: 'load', args: 'x'}, 'en-US'),
      unsupportedReason({type: 'page', name: ''}, 'en-US'),
      // @ts-expect-error the action is named in `name`
      unsupportedReason({type: 'page', action: 'load'}, 'en-US'),
    ]).toEqual([
      undefined,
      'a `page` step needs a nonempty action `name`',
      'a `page` step needs a nonempty action `name`',
    ])
  })

  test('Gboard drives compose, enter, backspace and page on both keyboards', () => {
    const steps: Step[] = [
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'compose', letters: 'kyou', commit: 'none'},
      {type: 'enter'},
      {type: 'backspace'},
      {type: 'backspace', times: 3},
      {type: 'page', name: 'load'},
    ]

    expect({
      en: steps.map((step) => unsupportedReason(step, 'en-US')),
      ja: steps.map((step) => unsupportedReason(step, 'ja-JP')),
    }).toEqual({
      en: [undefined, undefined, undefined, undefined, undefined, undefined],
      ja: [undefined, undefined, undefined, undefined, undefined, undefined],
    })
  })

  test('a candidate commit needs the Japanese keyboard', () => {
    const step: Step = {
      type: 'compose',
      letters: 'kyou',
      commit: {candidate: '今日'},
    }

    expect({
      en: unsupportedReason(step, 'en-US'),
      ja: unsupportedReason(step, 'ja-JP'),
    }).toEqual({
      en: "committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
      ja: undefined,
    })
  })

  test('`text` is composed from its letters in either case on English and drives no letter on Japanese QWERTY', () => {
    expect({
      en: unsupportedReason({type: 'type', text: 'foo'}, 'en-US'),
      enCapitals: ['Foo', 'Hello World', 'iPhone', 'ABC'].map((text) =>
        unsupportedReason({type: 'type', text}, 'en-US'),
      ),
      enAccented: unsupportedReason({type: 'type', text: 'Émile'}, 'en-US'),
      jaCapital: unsupportedReason({type: 'type', text: 'A'}, 'ja-JP'),
      ja: unsupportedReason({type: 'type', text: '今日'}, 'ja-JP'),
    }).toEqual({
      en: undefined,
      enCapitals: [undefined, undefined, undefined, undefined],
      enAccented:
        "'É' has no key on Gboard's English letter page, which only maps a to z",
      jaCapital:
        'Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
      ja: 'Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
    })
  })

  test('`letters` names a key by its lowercase letter on both layouts', () => {
    expect({
      en: ['k', 'K'].map((letters) =>
        unsupportedReason({type: 'compose', letters, commit: 'space'}, 'en-US'),
      ),
      ja: ['k', 'K'].map((letters) =>
        unsupportedReason({type: 'compose', letters, commit: 'space'}, 'ja-JP'),
      ),
    }).toEqual({
      en: [
        undefined,
        "`letters` names keys by their lowercase letter, and 'K' depends on Gboard's Shift state, so use 'k'",
      ],
      ja: [
        undefined,
        "`letters` names keys by their lowercase letter, and 'K' depends on Gboard's Shift state, so use 'k'",
      ],
    })
  })

  test("`text` leaves which non-letter has a key to Gboard's live pages, drives English letters on English only, and `letters` stays a to z", () => {
    expect({
      en: unsupportedReason(
        {type: 'type', text: 'foo- bar # **bold** (x)! 1@$&_+/\'":;?,.'},
        'en-US',
      ),
      ja: unsupportedReason(
        {type: 'type', text: '- #*@ (1.) !?~|\\[]{}<>“”‘’・¡¿€£¢©®™℃'},
        'ja-JP',
      ),
      jaBottomRow: unsupportedReason({type: 'type', text: '°§†‡‥…‰'}, 'ja-JP'),
      enNoRecordedKey: unsupportedReason({type: 'type', text: 'foo€'}, 'en-US'),
      enLetter: unsupportedReason({type: 'type', text: 'café'}, 'en-US'),
      control: unsupportedReason({type: 'type', text: 'a\nb'}, 'en-US'),
      jaLetters: unsupportedReason({type: 'type', text: '-a'}, 'ja-JP'),
      letters: unsupportedReason(
        {type: 'compose', letters: '- ', commit: 'space'},
        'en-US',
      ),
    }).toEqual({
      en: undefined,
      ja: undefined,
      jaBottomRow: undefined,
      enNoRecordedKey: undefined,
      enLetter:
        "'é' has no key on Gboard's English letter page, which only maps a to z",
      control: "'\\n' is a control character, which no Gboard key types",
      jaLetters:
        'Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
      letters: "'-' has no key on Gboard's letter page, which only maps a to z",
    })
  })

  test('`letters` without a key on the layout are rejected', () => {
    expect({
      en: ['💥', 'kyou1', 'kyou desu'].map((letters) =>
        unsupportedReason({type: 'compose', letters, commit: 'space'}, 'en-US'),
      ),
      ja: ['💥', 'kyou1', 'きょう'].map((letters) =>
        unsupportedReason({type: 'compose', letters, commit: 'space'}, 'ja-JP'),
      ),
    }).toEqual({
      en: [
        "'💥' has no key on Gboard's letter page, which only maps a to z",
        "'1' has no key on Gboard's letter page, which only maps a to z",
        "' ' has no key on Gboard's letter page, which only maps a to z",
      ],
      ja: [
        "'💥' has no key on Gboard's letter page, which only maps a to z",
        "'1' has no key on Gboard's letter page, which only maps a to z",
        "'き' has no key on Gboard's letter page, which only maps a to z",
      ],
    })
  })

  test('`text` or `letters` that is not a string is rejected', () => {
    expect([
      unsupportedReason({type: 'type', text: null} as never, 'en-US'),
      unsupportedReason({type: 'type', text: ['foo']} as never, 'en-US'),
      unsupportedReason(
        {type: 'compose', letters: null, commit: 'space'} as never,
        'en-US',
      ),
      unsupportedReason(
        {type: 'compose', letters: ['foo'], commit: 'space'} as never,
        'ja-JP',
      ),
    ]).toEqual([
      '`text` is None, not a string',
      "`text` is ['foo'], not a string",
      '`letters` is None, not a string',
      "`letters` is ['foo'], not a string",
    ])
  })

  test('a commit that is null, an array or not an object is rejected', () => {
    expect(
      [null, [], 1, true, {candidate: 1}].map((commit) =>
        unsupportedReason(
          {type: 'compose', letters: 'kyou', commit} as never,
          'ja-JP',
        ),
      ),
    ).toEqual([
      'unknown commit None',
      'unknown commit []',
      'unknown commit 1',
      'unknown commit True',
      "unknown commit {'candidate': 1}",
    ])
  })

  test('a backspace count that is not a positive integer is rejected', () => {
    expect([
      unsupportedReason({type: 'backspace', times: 0}, 'en-US'),
      unsupportedReason({type: 'backspace', times: 1.5}, 'en-US'),
    ]).toEqual([
      '`times` is 0, not a positive integer',
      '`times` is 1.5, not a positive integer',
    ])
  })

  test('an unknown step type or commit is rejected at type level and at runtime', () => {
    expect([
      // @ts-expect-error `moveCaret` is not a step type yet
      unsupportedReason({type: 'moveCaret', by: 1}, 'en-US'),
      unsupportedReason(
        // @ts-expect-error `enter` is not a commit
        {type: 'compose', letters: 'foo', commit: 'enter'},
        'en-US',
      ),
    ]).toEqual(["unknown step type 'moveCaret'", "unknown commit 'enter'"])
  })

  test('a step that is not an object is rejected', () => {
    expect(
      [null, undefined, [], 1, true, 'compose'].map((step) =>
        unsupportedReason(step as never, 'en-US'),
      ),
    ).toEqual([
      'None is not a step',
      'None is not a step',
      'unknown step type None',
      '1 is not a step',
      'True is not a step',
      "'compose' is not a step",
    ])
  })
})

describe(unsupportedNote.name, () => {
  test('Japanese text with a key map still requires romaji for letters', () => {
    expect(
      unsupportedNote([{type: 'type', text: 'か'}], 'ja-JP', true),
    ).toContain('pass the romaji as `letters`')
  })

  test('a case Gboard drives in full has no note', () => {
    expect(
      unsupportedNote(
        [
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
          {type: 'enter'},
          {type: 'backspace', times: 2},
        ],
        'ja-JP',
      ),
    ).toEqual(undefined)
  })

  test('a case with one step Gboard cannot drive names its position, type and reason', () => {
    expect(
      unsupportedNote(
        [
          {type: 'compose', letters: 'foo', commit: 'none'},
          {type: 'enter'},
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
          {type: 'backspace'},
        ],
        'en-US',
      ),
    ).toEqual(
      "Gboard cannot drive step 3 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
    )
  })

  test('a step that is not an object, or has no valid type, is named by its position alone', () => {
    expect(
      unsupportedNote(
        [null, undefined, {type: 'moveCaret'}, {type: 'enter'}] as never,
        'en-US',
      ),
    ).toEqual(
      "Gboard cannot drive step 1: None is not a step; step 2: None is not a step; step 3: unknown step type 'moveCaret'",
    )
  })

  test('a malformed step after a valid one is named before any step is driven', () => {
    expect(
      unsupportedNote(
        [
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
          {type: 'compose', letters: 'kyou'},
          {type: 'page', action: 'load'},
        ] as never,
        'ja-JP',
      ),
    ).toEqual(
      "Gboard cannot drive step 2 (compose): a `compose` step needs a `commit`: {candidate}, 'space' or 'none'; step 3 (page): a `page` step needs a nonempty action `name`",
    )
  })

  test('an empty slot in the steps is named like an undefined step', () => {
    const steps = new Array<Step>(2)
    steps[1] = {type: 'compose', letters: 'K', commit: 'space'}
    expect(unsupportedNote(steps, 'en-US')).toEqual(
      "Gboard cannot drive step 1: None is not a step; step 2 (compose): `letters` names keys by their lowercase letter, and 'K' depends on Gboard's Shift state, so use 'k'",
    )
  })
})
