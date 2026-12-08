import {describe, expect, test} from 'vitest'
import {holdsKeyboards, keyboardsFor, lastUsedForLanguage} from './keyboards.ts'

const ENGLISH = 'en_US@sw=QWERTY;hw=Automatic'
const ROMAJI = 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'
const KANA = 'ja_JP-Kana@sw=Kana-Japanese;hw=Automatic'

describe(keyboardsFor.name, () => {
  test('gives Japanese Romaji first, then Kana and English, and English alone otherwise', () => {
    expect([keyboardsFor('ja-JP'), keyboardsFor('en-US')]).toEqual([
      [ROMAJI, KANA, ENGLISH],
      [ENGLISH],
    ])
  })
})

describe(lastUsedForLanguage.name, () => {
  test('maps each input mode to the keyboard it names', () => {
    expect(lastUsedForLanguage(keyboardsFor('ja-JP'))).toEqual({
      'ja_JP-Romaji': ROMAJI,
      'ja_JP-Kana': KANA,
      'en_US': ENGLISH,
    })
  })
})

describe(holdsKeyboards.name, () => {
  test('finds the Japanese keyboards after iOS rewrote Kana-Japanese to Kana on boot, as it did on a runner', () => {
    expect(
      holdsKeyboards(
        [ROMAJI, 'ja_JP-Kana@sw=Kana;hw=Automatic', ENGLISH],
        keyboardsFor('ja-JP'),
      ),
    ).toEqual(true)
  })

  test('finds them whatever the layouts after @ are, and whatever order they are in', () => {
    expect([
      holdsKeyboards([ENGLISH, KANA, ROMAJI], keyboardsFor('ja-JP')),
      holdsKeyboards(
        ['ja_JP-Romaji@sw=QWERTY;hw=', 'ja_JP-Kana@sw=Kana', 'en_US@sw=AZERTY'],
        keyboardsFor('ja-JP'),
      ),
    ]).toEqual([true, true])
  })

  test('misses a device that holds only some of them, or none, or whose keyboards could not be read', () => {
    expect([
      holdsKeyboards([ROMAJI, ENGLISH], keyboardsFor('ja-JP')),
      holdsKeyboards([ENGLISH], keyboardsFor('ja-JP')),
      holdsKeyboards([], keyboardsFor('en-US')),
      holdsKeyboards(undefined, keyboardsFor('en-US')),
    ]).toEqual([false, false, false, false])
  })

  test('does not take a different input mode for one it wants, however alike it reads', () => {
    expect([
      holdsKeyboards(['en_GB@sw=QWERTY;hw=Automatic'], keyboardsFor('en-US')),
      holdsKeyboards(['ja_JP@sw=Kana;hw=Automatic'], keyboardsFor('ja-JP')),
    ]).toEqual([false, false])
  })
})
