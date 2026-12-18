import {describe, expect, test} from 'vitest'
import type {Step} from '../steps.ts'
import {unsupportedNote, unsupportedReason} from './support.ts'

describe(unsupportedReason.name, () => {
  test('Gboard drives compose, enter, backspace, page and tapCaret on both keyboards', () => {
    const steps: Step[] = [
      {type: 'tapCaret'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'compose', letters: 'kyou', commit: 'none'},
      {type: 'compose', letters: '', commit: 'space'},
      {type: 'enter'},
      {type: 'backspace'},
      {type: 'backspace', times: 3},
      {type: 'page', name: 'load'},
    ]

    expect({
      en: steps.map((step) => unsupportedReason(step, 'en-US')),
      ja: steps.map((step) => unsupportedReason(step, 'ja-JP')),
    }).toEqual({
      en: [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
      ja: [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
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

  test("`text` leaves which non-letter has a key to Gboard's live pages, and drives English letters on English only", () => {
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
    })
  })

  test('a mapped keyboard types any letter the map has, and still types no letter on Japanese', () => {
    expect({
      en: ['café', 'Émile', 'Привет'].map((text) =>
        unsupportedReason({type: 'type', text}, 'en-US', true),
      ),
      control: unsupportedReason({type: 'type', text: 'a\nb'}, 'en-US', true),
      ja: unsupportedReason({type: 'type', text: '今日'}, 'ja-JP', true),
    }).toEqual({
      en: [undefined, undefined, undefined],
      control: "'\\n' is a control character, which no Gboard key types",
      ja: 'Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
    })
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

  test('every step Gboard cannot drive is named, in one note', () => {
    expect(
      unsupportedNote(
        [
          {type: 'enter'},
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
          {type: 'type', text: 'a\nb'},
        ],
        'en-US',
      ),
    ).toEqual(
      "Gboard cannot drive step 2 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'; step 3 (type): '\\n' is a control character, which no Gboard key types",
    )
  })
})
