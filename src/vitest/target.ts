// Reads the device project a test file runs in from Vitest's provided context, where `jarProject` puts it.
// The key and its `version` stay internal: this function is the public way in.

import {inject} from 'vitest'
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
      /** The keyboard's regional BCP-47 tag, such as `ja-JP`. */
      keyboard: string
    }

/**
 * The device, keyboard and, on Android, layout of the `jarProject` project this test file runs in, so a
 * test can pick `test.fails`, `test.skip` or an expected value per platform. It reads them afresh on each
 * call and works at the top of a test file, while Vitest collects it, as well as inside a test.
 *
 * The values are the project's. Its global setup has already checked them against the device, keyboard and
 * layout `thumbjar run` prepared. They say nothing about the physical device, such as its OS version or model.
 *
 * Throws outside a test file (in a config file or global setup), in a project without `jarProject`'s
 * metadata, or when that metadata is not one this thumbjar knows.
 *
 * @example
 * ```ts
 * import {jar, jarTarget} from 'thumbjar/vitest'
 * import {test} from 'vitest'
 *
 * const enterTest = jarTarget().device === 'ios' ? test.fails : test
 *
 * enterTest('types a word', async (context) => {
 *   await jar(context).type('hello').run()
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
  const metadata = (
    typeof thumbjar === 'object' && thumbjar !== null ? thumbjar : {}
  ) as {
    version?: unknown
    device?: unknown
    keyboard?: unknown
    layout?: unknown
  }
  if (metadata.version !== 2) {
    throw new Error(
      `\`jarTarget()\` read \`thumbjar\` metadata of version ${shown(metadata.version)} in the provided context, which this thumbjar does not know; define the project with this thumbjar’s \`jarProject\`.`,
    )
  }
  const {device, keyboard, layout} = metadata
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
  if (layout === undefined) {
    return {device, keyboard}
  }
  if (device === 'ios') {
    throw new Error(
      `\`jarTarget()\` read the layout ${shown(layout)} for iOS in the provided context; only an Android project takes a layout.`,
    )
  }
  if (typeof layout !== 'string') {
    throw new Error(
      `\`jarTarget()\` read the layout ${shown(layout)} in the provided context; it must be a layout name.`,
    )
  }
  return {device, keyboard, layout}
}

/** A value read from the provided context, as a message names it. */
function shown(value: unknown): string {
  return value === undefined ? 'undefined' : JSON.stringify(value)
}
