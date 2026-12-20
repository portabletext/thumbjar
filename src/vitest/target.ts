// Reads the device project a test file runs in from Vitest's provided context, where `jarProject` puts it.
// The key and its `version` stay internal: this function is the public way in.

import {inspect} from 'node:util'
import {inject} from 'vitest'
import {isForm, unsupportedKeyboard} from '../ios/form.ts'
import type {} from './context.ts'

/**
 * The device and keyboard a `jarProject` project's test files are written for: `jarTarget()` returns it.
 *
 * @public
 */
export type JarTarget =
  | {
      device: 'android'
      /** The keyboard's regional BCP-47 tag, such as `en-US`, as the project resolved it. */
      keyboard: string
      /** The Gboard layout name, when the project set one. */
      layout?: string
    }
  | {
      device: 'ios'
      form: 'phone' | 'tablet'
      /** The keyboard's regional BCP-47 tag, such as `ja-JP`. */
      keyboard: string
    }

/**
 * The device, keyboard and iOS form or Android layout of the `jarProject` project this test file runs in, so a
 * test can pick `test.fails`, `test.skip` or an expected value per platform. It works at the top of a test
 * file, while Vitest collects it, as well as inside a test. Importing `thumbjar/vitest` reads nothing.
 *
 * The values are the project's metadata in the provided context. Once thumbjar's global setup has passed,
 * they match the device, form, keyboard and layout `thumbjar run` prepared. The iOS form is checked against
 * the simulator device type. The exact model is in `ranOn.model`, not the project metadata.
 *
 * Throws outside a test file (in a config file or global setup), and when the metadata is missing or is not
 * one this thumbjar supports: not an object, an unknown version or device, or an invalid form, keyboard or layout.
 *
 * @example
 * ```ts
 * import {jar, jarTarget} from 'thumbjar/vitest'
 * import {test} from 'vitest'
 *
 * const enterTest = jarTarget().device === 'ios' ? test.fails : test
 *
 * enterTest('types a word', async (context) => {
 *   await jar(context).thumb.type('hello').run()
 * })
 * ```
 *
 * @public
 */
export function jarTarget(): JarTarget {
  let thumbjar: unknown
  try {
    thumbjar = inject('thumbjar')
  } catch (error) {
    throw new Error(
      '`jarTarget()` reads the device of a `jarProject` project, in its test files; it cannot run here, outside a Vitest test file (in a config file or global setup, for example).',
      {cause: error},
    )
  }
  if (thumbjar === undefined) {
    throw new Error(
      '`jarTarget()` needs `thumbjar` in the provided context; define the project with `jarProject`.',
    )
  }
  if (typeof thumbjar !== 'object' || thumbjar === null) {
    throw new Error(
      `\`jarTarget()\` read \`thumbjar\` metadata ${shown(thumbjar)} in the provided context; it must be an object that \`jarProject\` provides.`,
    )
  }
  const metadata = thumbjar as {
    version?: unknown
    device?: unknown
    keyboard?: unknown
    layout?: unknown
    form?: unknown
  }
  if (metadata.version !== 3) {
    throw new Error(
      `\`jarTarget()\` read \`thumbjar\` metadata of version ${shown(metadata.version)} in the provided context, which this thumbjar does not know; define the project with this thumbjar’s \`jarProject\`.`,
    )
  }
  const {device, keyboard, layout, form} = metadata
  if (device !== 'android' && device !== 'ios') {
    throw new Error(
      `\`jarTarget()\` read the device ${shown(device)} in the provided context; a \`jarProject\` project types on "android" or "ios".`,
    )
  }
  if (typeof keyboard !== 'string' || keyboard === '') {
    throw new Error(
      `\`jarTarget()\` read the keyboard ${shown(keyboard)} in the provided context; it must be a keyboard tag such as "en-US".`,
    )
  }
  if (device === 'ios' && layout !== undefined) {
    throw new Error(
      `\`jarTarget()\` read the layout ${shown(layout)} for iOS in the provided context; only an Android project takes a layout.`,
    )
  }
  if (device === 'ios') {
    if (!isForm(form)) {
      throw new Error(
        `Invalid iOS form ${shown(form)} in the provided context; use phone or tablet.`,
      )
    }
    const problem = unsupportedKeyboard(form, keyboard)
    if (problem) {
      throw new Error(problem)
    }
    return {device, keyboard, form}
  }
  if (form !== undefined) {
    throw new Error('Only iOS takes a form in the provided context.')
  }
  if (layout === undefined) {
    return {device, keyboard}
  }
  if (typeof layout !== 'string') {
    throw new Error(
      `\`jarTarget()\` read the layout ${shown(layout)} in the provided context; it must be a layout name.`,
    )
  }
  return {device, keyboard, layout}
}

/**
 * A value read from the provided context, as a message names it. Vitest's `provide` takes any structured
 * clone (a BigInt, a cycle, a Map), so this prints on one line, bounded, and never throws; strings stay quoted.
 */
function shown(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value)
  }
  return inspect(value, {
    depth: 2,
    breakLength: Infinity,
    maxArrayLength: 10,
    maxStringLength: 80,
  })
}
