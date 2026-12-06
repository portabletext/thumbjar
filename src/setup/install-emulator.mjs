// The pinned emulator's install, which `thumbjar setup` runs, on a CI runner as anywhere else. `emulator-pin.json`
// beside it pins the emulator build and, for each host it has an archive for, the archive's URL, size and SHA-256.
//
// The archive is streamed to a private file, unpacked only once its size and SHA-256 match the pin, and swapped in for
// `$ANDROID_HOME/emulator`.

import {existsSync, readFileSync, renameSync} from 'node:fs'
import {join} from 'node:path'
import pin from './emulator-pin.json' with {type: 'json'}
import {
  ARCHIVE_ATTEMPTS,
  ARCHIVE_RETRY_SECONDS,
  installArchive,
} from './install-archive.mjs'

/**
 * @typedef {{version: string, build: string, url: string, size: number, sha256: string}} EmulatorPin
 */

/**
 * The pinned build and its archive for a host, by Node's `process.platform` and `process.arch`.
 *
 * @param {string} platform
 * @param {string} arch
 * @returns {EmulatorPin}
 */
export function emulatorPin(platform, arch) {
  /** @type {Record<string, {url: string, size: number, sha256: string}>} */
  const archives = pin.archives
  const archive = archives[`${platform}-${arch}`]
  if (archive === undefined) {
    throw new Error(
      `\`emulator-pin.json\` pins no emulator for ${platform} ${arch}`,
    )
  }
  return {version: pin.version, build: pin.build, ...archive}
}

/** One download of the 350 MB archive, its body included. portabletext/editor's install gave curl 120 seconds. */
const ARCHIVE_ATTEMPT_SECONDS = 120

/** Unpacking the verified archive, 860 MB unpacked. It took 9 seconds locally. */
const UNPACK_SECONDS = 120

/**
 * The budget of the step's timed stages: every download times out, with the waits between them, then the unpack
 * runs to its bound. Hashing runs inside each download's bound. Creating the staging directory, reading the unpacked
 * `source.properties`, the swap and the cleanup have no bound of their own and are not counted.
 */
export const TIMED_STAGES_SECONDS =
  ARCHIVE_ATTEMPTS * ARCHIVE_ATTEMPT_SECONDS +
  (ARCHIVE_ATTEMPTS - 1) * ARCHIVE_RETRY_SECONDS +
  UNPACK_SECONDS

/**
 * Download the pinned archive, check its size and SHA-256, unpack it next to `$ANDROID_HOME/emulator` and only then
 * swap it in. A failure that throws restores the SDK's emulator as it was, or names where it is kept when restoring
 * fails too. A hard kill between the swap's two renames can leave `$ANDROID_HOME/emulator` missing and the old
 * emulator at `previous` in a `.thumbjar-emulator-` directory in `$ANDROID_HOME`, which no later run looks at. Assumes
 * one writer per SDK: nothing serializes two installs into the same SDK.
 *
 * @param {object} options
 * @param {string} options.sdk `$ANDROID_HOME`.
 * @param {EmulatorPin} options.pinned
 * @param {number} [options.retrySeconds]
 * @param {(from: string, to: string) => void} [options.rename] Moves directories in the swap.
 * @param {(line: string) => void} [options.log]
 */
export async function installEmulator({
  sdk,
  pinned,
  retrySeconds = ARCHIVE_RETRY_SECONDS,
  rename = renameSync,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  await installArchive({
    destination: join(sdk, 'emulator'),
    label: 'emulator',
    stagingName: 'emulator',
    pinned,
    attemptSeconds: ARCHIVE_ATTEMPT_SECONDS,
    unpackSeconds: UNPACK_SECONDS,
    retrySeconds,
    rename,
    log,
    prepare(unpacked) {
      const staged = join(unpacked, 'emulator')
      const found = buildId(join(staged, 'source.properties'))
      if (found !== pinned.build) {
        throw new Error(
          `the verified emulator archive unpacks build ${found ?? '(none)'}, not the pinned build ${pinned.build}`,
        )
      }
      return staged
    },
  })
}

/**
 * The `Pkg.BuildId` in `properties`, or `undefined` when the file or the field is missing.
 *
 * @param {string} properties
 */
function buildId(properties) {
  if (!existsSync(properties)) {
    return undefined
  }
  return /^Pkg\.BuildId\s*=\s*(.*)$/m
    .exec(readFileSync(properties, 'utf8'))?.[1]
    ?.trim()
}
