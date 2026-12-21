import {describe, expect, test} from 'vitest'
import {
  holdsKeyboards,
  keyboardsChanged,
  keyboardsFor,
  lastUsedForLanguage,
} from './keyboards.ts'

const EMOJI = 'emoji@sw=Emoji'
const ENGLISH = 'en_US@sw=QWERTY;hw=Automatic'
const ENGLISH_JP = 'en_JP@sw=QWERTY;hw=Automatic'
const ROMAJI = 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'
const KANA = 'ja_JP-Kana@sw=Kana-Japanese;hw=Automatic'

describe(keyboardsFor.name, () => {
  test('puts emoji last after the text keyboards for each tag', () => {
    expect([keyboardsFor('ja-JP'), keyboardsFor('en-US')]).toEqual([
      [ROMAJI, KANA, ENGLISH_JP, EMOJI],
      [ENGLISH, EMOJI],
    ])
  })
})

describe(lastUsedForLanguage.name, () => {
  test('maps each input mode to the keyboard it names', () => {
    expect(lastUsedForLanguage(keyboardsFor('ja-JP'))).toEqual({
      'ja_JP-Romaji': ROMAJI,
      'ja_JP-Kana': KANA,
      'en_JP': ENGLISH_JP,
      'emoji': EMOJI,
    })
  })
})

describe(holdsKeyboards.name, () => {
  test('finds the Japanese keyboards after iOS rewrote Kana-Japanese to Kana on boot, as it did on a runner', () => {
    expect(
      holdsKeyboards(
        [ROMAJI, 'ja_JP-Kana@sw=Kana;hw=Automatic', ENGLISH_JP, EMOJI],
        keyboardsFor('ja-JP'),
      ),
    ).toEqual(true)
  })

  test('finds them whatever the layouts after @ are, and whatever order they are in', () => {
    expect([
      holdsKeyboards([ENGLISH_JP, KANA, ROMAJI, EMOJI], keyboardsFor('ja-JP')),
      holdsKeyboards(
        [
          'ja_JP-Romaji@sw=QWERTY;hw=',
          'ja_JP-Kana@sw=Kana',
          'en_JP@sw=AZERTY',
          EMOJI,
        ],
        keyboardsFor('ja-JP'),
      ),
    ]).toEqual([true, true])
  })

  test('misses a device that holds only some of them, or none, or whose keyboards could not be read', () => {
    expect([
      holdsKeyboards([ROMAJI, ENGLISH_JP, EMOJI], keyboardsFor('ja-JP')),
      holdsKeyboards([ENGLISH_JP, EMOJI], keyboardsFor('ja-JP')),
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
      keyboardsChanged([ENGLISH, EMOJI], keyboardsFor('en-US')),
      keyboardsChanged(
        [ROMAJI, 'ja_JP-Kana@sw=Kana;hw=Automatic', ENGLISH_JP, EMOJI],
        keyboardsFor('ja-JP'),
      ),
    ]).toEqual([undefined, undefined])
  })

  test('reports a missing emoji keyboard after boot', () => {
    expect(keyboardsChanged([ENGLISH], keyboardsFor('en-US'))).toEqual(
      `the simulator no longer holds ${EMOJI}. AppleKeyboards is [${ENGLISH}], and thumbjar set up [${ENGLISH}, ${EMOJI}].`,
    )
  })

  test('reports emoji as added when the wanted list omits it', () => {
    expect(keyboardsChanged([ENGLISH, EMOJI], [ENGLISH])).toEqual(
      `iOS added the keyboard emoji. AppleKeyboards is [${ENGLISH}, ${EMOJI}], and thumbjar set up [${ENGLISH}].`,
    )
  })

  test('names multilingual typing and the whole list, as iOS left it on a Mac that added Danish to an English run', () => {
    expect(
      keyboardsChanged(
        ['en_US@sw=QWERTY;hw=Automatic;ml=1', 'da_DK@ml=1', 'emoji@sw=Emoji'],
        keyboardsFor('en-US'),
      ),
    ).toEqual(
      'iOS turned multilingual typing on. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic;ml=1, da_DK@ml=1, emoji@sw=Emoji], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic, emoji@sw=Emoji].',
    )
  })

  test('names a keyboard iOS added on its own, such as Danish', () => {
    expect(
      keyboardsChanged(
        [ENGLISH, EMOJI, 'da_DK@sw=QWERTY'],
        keyboardsFor('en-US'),
      ),
    ).toEqual(
      'iOS added the keyboard da_DK. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic, emoji@sw=Emoji, da_DK@sw=QWERTY], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic, emoji@sw=Emoji].',
    )
  })

  test('passes the list a ja-JP run comes up with on this runtime, and names en_JP gone on one that kept en_US instead', () => {
    expect([
      keyboardsChanged(
        [
          ROMAJI,
          'ja_JP-Kana@sw=Kana;hw=Automatic',
          'en_JP@hw=Automatic;sw=QWERTY',
          'emoji@sw=Emoji',
        ],
        keyboardsFor('ja-JP'),
      ),
      keyboardsChanged(
        [ROMAJI, 'ja_JP-Kana@sw=Kana;hw=Automatic', ENGLISH, 'emoji@sw=Emoji'],
        keyboardsFor('ja-JP'),
      ),
    ]).toEqual([
      undefined,
      'the simulator no longer holds en_JP@sw=QWERTY;hw=Automatic. AppleKeyboards is [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana;hw=Automatic, en_US@sw=QWERTY;hw=Automatic, emoji@sw=Emoji], and thumbjar set up [ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic, ja_JP-Kana@sw=Kana-Japanese;hw=Automatic, en_JP@sw=QWERTY;hw=Automatic, emoji@sw=Emoji].',
    ])
  })

  test('says a list it could not read answers nothing about the keyboards a test would type on', () => {
    expect(keyboardsChanged(undefined, keyboardsFor('en-US'))).toEqual(
      "the simulator's AppleKeyboards could not be read, so thumbjar cannot tell which keyboards a test would type on.",
    )
  })
})
