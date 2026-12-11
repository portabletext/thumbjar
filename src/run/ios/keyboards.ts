// The keyboards a project's tag needs in the simulator, and whether a device already holds them.

/** One entry of `AppleKeyboards`: the input mode, then the software and hardware layouts iOS may rewrite. */
const ENGLISH = 'en_US@sw=QWERTY;hw=Automatic'
const ROMAJI = 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'
const KANA = 'ja_JP-Kana@sw=Kana-Japanese;hw=Automatic'

/**
 * Scratch probe for the iOS ladder's rung 4, not for merge: the English keyboard of a Japanese device.
 *
 * A ja-JP run writes `AppleLocale` `ja_JP`, and iOS then rewrites the English keyboard to the region's own
 * `en_JP`. Every ja-JP leg recorded on this runtime reads the same list back after the boot, `[ja_JP-Romaji,
 * ja_JP-Kana, en_JP, emoji]` (runs 48785478876, 48383216093 and the four ios-ci proof runs before them), so
 * `keyboardsChanged` answers "the simulator no longer holds en_US" and the run fails in its prepare stage
 * before any test. Asking for the entry iOS keeps is what lets a ja-JP iOS project start at all.
 *
 * This is the probe's one change to src. It is not the rung 2 fix: whether to seed `en_JP`, to accept either
 * English entry, or to keep the device in English and only its keyboards Japanese, is a rung 2 question that
 * needs its own evidence. Should iOS rewrite it the other way on some runner, the run says so in `sim.txt`
 * and fails the same way, which is the check doing its job.
 */
const ENGLISH_ON_JAPANESE = 'en_JP@sw=QWERTY;hw=Automatic'

/**
 * The `AppleKeyboards` the simulator needs for `keyboard`, the first being the one it comes up on. Japanese gets
 * Romaji first, then Kana, then English, since the backend taps Next keyboard to reach the one the test types on
 * and a Japanese device still needs English for the Latin letters.
 */
export function keyboardsFor(keyboard: string): string[] {
  return keyboard === 'ja-JP' ? [ROMAJI, KANA, ENGLISH_ON_JAPANESE] : [ENGLISH]
}

/** `KeyboardLastUsedForLanguage`, which maps each keyboard's input mode to the entry it was last used as. */
export function lastUsedForLanguage(
  keyboards: string[],
): Record<string, string> {
  return Object.fromEntries(keyboards.map((entry) => [inputMode(entry), entry]))
}

/**
 * Whether a device whose `AppleKeyboards` is `found` already holds every keyboard in `wanted`.
 *
 * Only the input mode before `@` is compared: iOS rewrites the layouts after it on boot, and has rewritten
 * `ja_JP-Kana@sw=Kana-Japanese` to `ja_JP-Kana@sw=Kana`, so a device seeded by an earlier run would otherwise look
 * unseeded and be shut down and written again every time.
 */
export function holdsKeyboards(
  found: string[] | undefined,
  wanted: string[],
): boolean {
  if (found === undefined) {
    return false
  }
  const modes = new Set(found.map(inputMode))
  return wanted.every((entry) => modes.has(inputMode(entry)))
}

/**
 * The emoji keyboard, which iOS adds to every list of its own accord. No step taps it, and it carries no
 * multilingual typing, so a list that gained it is still the list thumbjar set up.
 */
const EMOJI = 'emoji'

/**
 * What iOS changed about `found` since thumbjar wrote `wanted`, as the sentence to fail the run with, or
 * `undefined` once the list is still the one a test can type on.
 *
 * iOS edits `AppleKeyboards` after boot: on a Mac it turned multilingual typing on and added the host's own
 * Danish keyboard, which relabels the space key and reloads the keyboard under a tap in flight, and on a
 * Japanese device it rewrote `en_US` to the region's `en_JP`, which no step then finds. Both leave the
 * keyboards a test types on different from the ones the run set up, so the run says which list it found
 * rather than typing into it.
 */
export function keyboardsChanged(
  found: string[] | undefined,
  wanted: string[],
): string | undefined {
  if (found === undefined) {
    return "the simulator's AppleKeyboards could not be read, so thumbjar cannot tell which keyboards a test would type on."
  }
  const lists = `AppleKeyboards is [${found.join(', ')}], and thumbjar set up [${wanted.join(', ')}].`
  if (found.some(multilingual)) {
    return `iOS turned multilingual typing on. ${lists}`
  }
  // A keyboard that is gone before one that arrived: iOS rewriting `en_US` to `en_JP` is both at once, and
  // the keyboard a step can no longer reach is what the run is about to fail on.
  const gone = wanted.find((entry) => !holdsKeyboards(found, [entry]))
  if (gone !== undefined) {
    return `the simulator no longer holds ${gone}. ${lists}`
  }
  const modes = new Set(wanted.map(inputMode))
  const added = found.find(
    (entry) => inputMode(entry) !== EMOJI && !modes.has(inputMode(entry)),
  )
  return added === undefined
    ? undefined
    : `iOS added the keyboard ${inputMode(added)}. ${lists}`
}

/** Whether `keyboard` types in several languages at once, which iOS marks `;ml=1` or `@ml=1`. */
function multilingual(keyboard: string): boolean {
  return /[@;]ml=1(;|$)/.test(keyboard)
}

function inputMode(keyboard: string): string {
  return keyboard.split('@')[0]!
}
