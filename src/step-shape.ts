// The shape every `Step` must have, checked the same way on Android and iOS before either touches the
// device, so a malformed step late in a case, or a step in a shape this release removed, never runs halfway.

import {pyRepr} from './device/util.ts'
import type {Step} from './steps.ts'

/**
 * The rejection of a case whose steps are not all well-formed `Step`s, which `.run()` throws before it
 * touches the device. A reader of the case sees an ordinary `Error` with the message naming each
 * malformed step; the class is thumbjar's own, so the writer of a call's line can tell a mistake in the
 * case apart from a fault of the driver's, which is what the two look like at that point: a call the
 * driver never recorded.
 *
 * Not exported from the package. A consumer catches it as the `Error` it is, by its message.
 */
export class MalformedStepsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MalformedStepsError'
  }
}

/**
 * Fail the case when any step is not a well-formed `Step`, naming every one by its position, its type when
 * it has a known one, and why. A malformed step is a mistake in the case, not something the device could
 * answer, so it ends the test before either backend opens a session.
 */
export function assertStepsWellFormed(steps: Step[]): void {
  const malformed = namedSteps(steps, stepShapeReason)
  if (malformed !== undefined) {
    throw new MalformedStepsError(`Malformed ${malformed}`)
  }
}

/**
 * The note that skips a case `keyboard` cannot drive, naming each step it cannot drive by its position, its
 * type when it has a known one, and why, or `undefined` when it can drive every step. Every step has passed
 * `assertStepsWellFormed` before `reason` sees it, so `reason` answers only for a well-formed step.
 */
export function cannotDriveNote(
  keyboard: 'Gboard' | 'The iOS keyboard',
  steps: Step[],
  reason: (step: Step) => string | undefined,
): string | undefined {
  const unsupported = namedSteps(steps, reason)
  return unsupported === undefined
    ? undefined
    : `${keyboard} cannot drive ${unsupported}`
}

/**
 * Every step `why` names, as `step 1 (compose): …; step 3: …`, or `undefined` when it names none. A step
 * whose type is unknown is named by its position alone.
 */
function namedSteps(
  steps: Step[],
  why: (step: Step) => string | undefined,
): string | undefined {
  // `Array.from` visits an empty slot as `undefined`, where `map` and `every` skip it and would let it
  // reach the device.
  const named = Array.from(steps, (step, index) => {
    const reason = why(step)
    if (reason === undefined) {
      return undefined
    }
    const type = stepType(step)
    return `step ${index + 1}${type === undefined ? '' : ` (${type})`}: ${reason}`
  }).filter((entry) => entry !== undefined)
  return named.length === 0 ? undefined : named.join('; ')
}

/** Why `step` is not a well-formed `Step`, or `undefined` when it is. */
function stepShapeReason(step: Step): string | undefined {
  if (typeof step !== 'object' || step === null) {
    return `${pyRepr(step)} is not a step`
  }
  const type: unknown = step.type
  switch (step.type) {
    case 'compose':
      return composeShapeReason(step)
    case 'type':
      return typeof step.text === 'string'
        ? undefined
        : `\`text\` is ${pyRepr(step.text)}, not a string`
    case 'page':
      return typeof step.name === 'string' && step.name.length > 0
        ? undefined
        : 'a `page` step needs a nonempty action `name`'
    case 'enter':
    case 'tapCaret':
      return undefined
    case 'tapPage':
      return typeof step.selector === 'string'
        ? undefined
        : `\`selector\` is ${pyRepr(step.selector)}, not a string`
    case 'doubleTap':
    case 'tap':
    case 'longPress':
      return Number.isInteger(step.at) && step.at >= 0
        ? undefined
        : `\`at\` is ${pyRepr(step.at)}, not the index of a grapheme, an integer from 0`
    case 'backspace':
      return step.times === undefined ||
        (Number.isInteger(step.times) && step.times > 0)
        ? undefined
        : `\`times\` is ${pyRepr(step.times)}, not a positive integer`
  }
  return `unknown step type ${pyRepr(type)}`
}

/** The type of `step` when it has a known one. */
function stepType(step: Step): Step['type'] | undefined {
  if (typeof step !== 'object' || step === null) {
    return undefined
  }
  const type: unknown = step.type
  return type === 'compose' ||
    type === 'type' ||
    type === 'enter' ||
    type === 'backspace' ||
    type === 'page' ||
    type === 'tapCaret' ||
    type === 'tap' ||
    type === 'doubleTap' ||
    type === 'tapPage' ||
    type === 'longPress'
    ? type
    : undefined
}

function composeShapeReason(
  step: Extract<Step, {type: 'compose'}>,
): string | undefined {
  const {letters, commit} = step
  if (letters === undefined && 'text' in step) {
    return 'a `compose` step taps `letters`, and a `type` step types `text`'
  }
  if (typeof letters !== 'string') {
    return `\`letters\` is ${pyRepr(letters)}, not a string`
  }
  // Both keyboards name a letter key by its lowercase letter, which finds the same key whether the
  // keyboard shows capitals or not. Any other character is text the keyboard types, not a key to tap.
  const keyless = [...letters].find((character) => !/^[a-z]$/.test(character))
  if (keyless !== undefined) {
    return `\`letters\` names keys by their lowercase letter a to z, and ${pyRepr(keyless)} is not one, so pass that text to \`.type(text)\``
  }
  if (commit === undefined) {
    return "a `compose` step needs a `commit`: {candidate}, 'space' or 'none'"
  }
  if (commit === 'space' || commit === 'none') {
    return undefined
  }
  if (
    typeof commit !== 'object' ||
    commit === null ||
    typeof commit.candidate !== 'string'
  ) {
    return `unknown commit ${pyRepr(commit)}`
  }
  return undefined
}
