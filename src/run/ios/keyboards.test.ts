import {describe, expect, test} from 'vitest'
import {
  holdsKeyboards,
  keyboardsChanged,
  keyboardsFor,
  lastUsedForLanguage,
} from './keyboards.ts'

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

describe(keyboardsChanged.name, () => {
  test('finds nothing changed in the list thumbjar set up, nor in one whose layouts iOS rewrote after @', () => {
    expect([
      keyboardsChanged([ENGLISH], keyboardsFor('en-US')),
      keyboardsChanged(
        [ROMAJI, 'ja_JP-Kana@sw=Kana;hw=Automatic', ENGLISH],
        keyboardsFor('ja-JP'),
      ),
    ]).toEqual([undefined, undefined])
  })

  test('leaves the emoji keyboard iOS adds to every list alone, since no step taps it', () => {
    expect(
      keyboardsChanged([ENGLISH, 'emoji@sw=Emoji'], keyboardsFor('en-US')),
    ).toEqual(undefined)
  })

  test('names multilingual typing and the whole list, as iOS left it on a Mac that added Danish to an English run', () => {
    expect(
      keyboardsChanged(
        ['en_US@sw=QWERTY;hw=Automatic;ml=1', 'da_DK@ml=1', 'emoji@sw=Emoji'],
        keyboardsFor('en-US'),
      ),
    ).toEqual(
      'iOS turned multilingual typing on. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic;ml=1, da_DK@ml=1, emoji@sw=Emoji], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic].',
    )
  })

  test('names a keyboard iOS added on its own, which the emoji one is not', () => {
    expect(
      keyboardsChanged([ENGLISH, 'da_DK@sw=QWERTY'], keyboardsFor('en-US')),
    ).toEqual(
      'iOS added the keyboard da_DK. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic, da_DK@sw=QWERTY], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic].',
    )
  })

  test('names the keyboard that is gone when iOS rewrote en_US to the region’s en_JP, as it did on a Japanese run', () => {
    expect(
      keyboardsChanged(
        [
          ROMAJI,
          'ja_JP-Kana@sw=Kana;hw=Automatic',
          'en_JP@hw=Automatic;sw=QWERTY',
          'emoji@sw=Emoji',
        ],
        keyboardsFor('ja-JP'),
      ),
    ).toEqual(
      'the simulator no longer holds en_US@sw=QWERTY;hw=Automatic. AppleKeyboards is [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana;hw=Automatic, en_JP@hw=Automatic;sw=QWERTY, emoji@sw=Emoji], and thumbjar set up [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana-Japanese;hw=Automatic, en_US@sw=QWERTY;hw=Automatic].',
    )
  })

  test('says a list it could not read answers nothing about the keyboards a test would type on', () => {
    expect(keyboardsChanged(undefined, keyboardsFor('en-US'))).toEqual(
      "the simulator's AppleKeyboards could not be read, so thumbjar cannot tell which keyboards a test would type on.",
    )
  })
})
