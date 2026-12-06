// The uiautomator2 server jar thumbjar ships in `vendor/u2/u2.jar`, built from upstream with `vendor/u2/events.patch`
// as `vendor/u2/README.md` describes, and its hash check before the driver pushes it to the device.

import {createHash} from 'node:crypto'
import {existsSync, readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

/** The sha256 of `vendor/u2/u2.jar`. */
export const JAR_SHA256 =
  '11e167cc063f3f6b3f7ff88a6069944387e58b9a67a5357ca4713c3540fb8e23'

/** The sha256 of the `vendor/u2/events.patch` that `vendor/u2/u2.jar` was built from. */
export const PATCH_SHA256 =
  '740571f79766b84c99bb8cca42121a2d55ccd148a76502e46b62f82913fec774'

/** The path of the jar in thumbjar's package, after checking that its sha256 is the pinned one. */
export function packagedJar({
  path = fileURLToPath(
    new URL('vendor/u2/u2.jar', import.meta.resolve('thumbjar/package.json')),
  ),
  sha256: expected = JAR_SHA256,
}: {path?: string; sha256?: string} = {}): string {
  if (!existsSync(path)) {
    throw new Error(
      `The uiautomator2 server jar ${path} is missing. Reinstall thumbjar.`,
    )
  }
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
  if (hash !== expected) {
    throw new Error(
      `The uiautomator2 server jar ${path} has sha256 ${hash}, expected ${expected}. Reinstall thumbjar.`,
    )
  }
  return path
}
