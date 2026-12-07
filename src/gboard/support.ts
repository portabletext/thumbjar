// Which steps Gboard in Android Chrome can drive. `jar(context).run()` checks every step before it touches
// the device, and skips the test of a case it cannot drive, so the case never runs halfway.

import {pyRepr} from '../device/util.ts'
import {composes} from '../keyboard.ts'
import {stepShapeReason, stepType} from '../step-shape.ts'
import type {ResolvedRunOptions, Step} from '../steps.ts'

/**
 * The keys of Gboard's letter page on both layouts, by their lowercase letter. `keyboardState` reads a
 * dump as a whole layout only when it has every one, so a `compose` step can tap these and nothing else.
 * `tapKey` finds a key labelled with the letter or its capital, so the lowercase letter names the key
 * whether Gboard shows capitals or not.
 */
export const LETTERS = [...'abcdefghijklmnopqrstuvwxyz']

/** Why Gboard cannot drive `step` on `keyboard`, or `undefined` when it can. */
export function unsupportedReason(
  step: Step,
  keyboard: ResolvedRunOptions['keyboard'],
  mapped = false,
): string | undefined {
  const shape = stepShapeReason(step)
  if (shape !== undefined) {
    return shape
  }
  switch (step.type) {
    case 'compose':
      return unsupportedCompose(step, keyboard)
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
  // `Array.from` visits an empty slot as `undefined`, where `map` and `every` skip it and would let it
  // reach the device.
  const unsupported = Array.from(steps, (step, index) => {
    const reason = unsupportedReason(step, keyboard, mapped)
    if (reason === undefined) {
      return undefined
    }
    const type = stepType(step)
    return `step ${index + 1}${type === undefined ? '' : ` (${type})`}: ${reason}`
  }).filter((entry) => entry !== undefined)
  if (unsupported.length === 0) {
    return undefined
  }
  return `Gboard cannot drive ${unsupported.join('; ')}`
}

/** Why Gboard cannot drive a well-formed `compose` step on `keyboard`. */
function unsupportedCompose(
  step: Extract<Step, {type: 'compose'}>,
  keyboard: ResolvedRunOptions['keyboard'],
): string | undefined {
  const {letters, commit} = step
  const keyless = [...letters].find((character) => !LETTERS.includes(character))
  if (keyless !== undefined && LETTERS.includes(keyless.toLowerCase())) {
    // `tapKey` finds a capital only while Gboard shows capitals, which follows its Shift state, and the
    // lowercase letter finds the same key in either state.
    return `\`letters\` names keys by their lowercase letter, and ${pyRepr(keyless)} depends on Gboard's Shift state, so use ${pyRepr(keyless.toLowerCase())}`
  }
  if (keyless !== undefined) {
    return `${pyRepr(keyless)} has no key on Gboard's letter page, which only maps a to z`
  }
  if (typeof commit === 'object' && !composes(keyboard)) {
    return "committing with a candidate needs a Japanese keyboard such as 'ja-JP'"
  }
  return undefined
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
