// The keyboards a project's tag needs in the simulator, and whether a device already holds them.

/** One entry of `AppleKeyboards`: the input mode, then the software and hardware layouts iOS may rewrite. */
const ENGLISH = 'en_US@sw=QWERTY;hw=Automatic'
const ROMAJI = 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'
const KANA = 'ja_JP-Kana@sw=Kana-Japanese;hw=Automatic'

/**
 * The `AppleKeyboards` the simulator needs for `keyboard`, the first being the one it comes up on. Japanese gets
 * Romaji first, then Kana, then English, since the backend taps Next keyboard to reach the one the test types on
 * and a Japanese device still needs English for the Latin letters.
 */
export function keyboardsFor(keyboard: string): string[] {
  return keyboard === 'ja-JP' ? [ROMAJI, KANA, ENGLISH] : [ENGLISH]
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

function inputMode(keyboard: string): string {
  return keyboard.split('@')[0]!
}
