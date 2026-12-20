// Which steps Gboard in Android Chrome can drive. `jar(context).run()` checks every step before it touches
// the device, and skips the test of a case it cannot drive, so the case never runs halfway.

import {pyRepr} from '../device/util.ts'
import {graphemes, keylessReason} from '../key-map.ts'
import {composes} from '../keyboard.ts'
import {cannotDriveNote} from '../step-shape.ts'
import type {ResolvedRunOptions, Step} from '../steps.ts'

/**
 * The keys a backend has in hand for a `type` step, once its map is final: the whole keyboard on iOS, and on
 * Gboard the pages the on-demand search reached. Without it a `type` step is checked by the rules alone, so
 * a character the search would still find is never called keyless.
 */
export type MappedKeys = {
  /** Whether the keyboard types `character`, from the map and from any key the map does not hold. */
  types(character: string): boolean
  /** The pages the map holds, named in the note, or `undefined` to leave them out of it. */
  searched?: string[]
}

/**
 * The keys of Gboard's letter page on both layouts, by their lowercase letter. `keyboardState` reads a
 * dump as a whole layout only when it has every one, so a `compose` step can tap these and nothing else.
 * `tapKey` finds a key labelled with the letter or its capital, so the lowercase letter names the key
 * whether Gboard shows capitals or not.
 */
export const LETTERS = [...'abcdefghijklmnopqrstuvwxyz']

/** Why Gboard cannot drive the well-formed `step` on `keyboard`, or `undefined` when it can. */
export function unsupportedReason(
  step: Step,
  keyboard: ResolvedRunOptions['keyboard'],
  mapped = false,
  keys?: MappedKeys,
): string | undefined {
  switch (step.type) {
    case 'compose':
      return typeof step.commit === 'object' && !composes(keyboard)
        ? "committing with a candidate needs a Japanese keyboard such as 'ja-JP'"
        : undefined
    case 'type':
      return unsupportedText(step, keyboard, mapped, keys)
    case 'enter':
    case 'backspace':
    case 'page':
    case 'tapCaret':
    case 'tap':
    case 'doubleTap':
    case 'tapPage':
    case 'longPress':
      return undefined
  }
}

/**
 * Why Gboard cannot drive a case, naming each step it cannot drive by its position and type, or
 * `undefined` when it can drive every step.
 */
export function unsupportedNote(
  steps: Step[],
  keyboard: ResolvedRunOptions['keyboard'],
  mapped = false,
  keys?: MappedKeys,
): string | undefined {
  return cannotDriveNote('Gboard', steps, (step) =>
    unsupportedReason(step, keyboard, mapped, keys),
  )
}

function unsupportedText(
  step: Extract<Step, {type: 'type'}>,
  keyboard: ResolvedRunOptions['keyboard'],
  mapped: boolean,
  keys?: MappedKeys,
): string | undefined {
  const {text} = step
  if (
    composes(keyboard) &&
    [...text].some((character) => /\p{L}/u.test(character))
  ) {
    return 'Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`'
  }
  const control = [...text].find((character) => /\p{Cc}/u.test(character))
  if (control !== undefined) {
    return `${pyRepr(control)} is a control character, which no Gboard key types`
  }
  const unmapped = [...text].find(
    (character) =>
      !mapped && /\p{L}/u.test(character) && !/^[a-zA-Z]$/.test(character),
  )
  if (unmapped !== undefined) {
    return `${pyRepr(unmapped)} has no key on Gboard's English letter page, which only maps a to z`
  }
  if (keys !== undefined) {
    const keyless = graphemes(text).find((character) => !keys.types(character))
    if (keyless !== undefined) {
      return keylessReason(keyless, keys.searched)
    }
  }
  return undefined
}
