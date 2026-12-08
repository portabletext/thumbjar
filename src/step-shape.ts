// The shape every `Step` must have, checked the same way on Android and iOS before either touches the
// device, so a malformed step late in a case, or a step in a shape this release removed, never runs halfway.

import {pyRepr} from './device/util.ts'
import type {Step} from './steps.ts'

/** Why `step` is not a well-formed `Step`, or `undefined` when it is. */
export function stepShapeReason(step: Step): string | undefined {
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
      return undefined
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
    type === 'page'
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

/**
 * The note that skips a case `keyboard` cannot drive, naming each step it cannot drive by its position, its
 * type when it has a known one, and why, or `undefined` when it can drive every step. Every step passes the
 * shape check before `reason` sees it, so Android and iOS reject a malformed step with the same words.
 */
export function cannotDriveNote(
  keyboard: 'Gboard' | 'The iOS keyboard',
  steps: Step[],
  reason: (step: Step) => string | undefined,
): string | undefined {
  // `Array.from` visits an empty slot as `undefined`, where `map` and `every` skip it and would let it
  // reach the device.
  const unsupported = Array.from(steps, (step, index) => {
    const why = stepShapeReason(step) ?? reason(step)
    if (why === undefined) {
      return undefined
    }
    const type = stepType(step)
    return `step ${index + 1}${type === undefined ? '' : ` (${type})`}: ${why}`
  }).filter((entry) => entry !== undefined)
  return unsupported.length === 0
    ? undefined
    : `${keyboard} cannot drive ${unsupported.join('; ')}`
}
