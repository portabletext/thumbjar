// Which steps Gboard in Android Chrome can drive. `jar(context).run()` checks every step before it touches
// the device, and skips the test of a case it cannot drive, so the case never runs halfway.

import {pyRepr} from '../device/util.ts'
import {composes} from '../keyboard.ts'
import {cannotDriveNote} from '../step-shape.ts'
import type {ResolvedRunOptions, Step} from '../steps.ts'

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
): string | undefined {
  switch (step.type) {
    case 'compose':
      return typeof step.commit === 'object' && !composes(keyboard)
        ? "committing with a candidate needs a Japanese keyboard such as 'ja-JP'"
        : undefined
    case 'type':
      return unsupportedText(step, keyboard, mapped)
    default:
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
): string | undefined {
  return cannotDriveNote('Gboard', steps, (step) =>
    unsupportedReason(step, keyboard, mapped),
  )
}

function unsupportedText(
  step: Extract<Step, {type: 'type'}>,
  keyboard: ResolvedRunOptions['keyboard'],
  mapped: boolean,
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
  const keyless = [...text].find(
    (character) =>
      !mapped && /\p{L}/u.test(character) && !/^[a-zA-Z]$/.test(character),
  )
  if (keyless !== undefined) {
    return `${pyRepr(keyless)} has no key on Gboard's English letter page, which only maps a to z`
  }
  return undefined
}
