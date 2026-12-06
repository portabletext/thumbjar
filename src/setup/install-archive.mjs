import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs'
import {dirname, join} from 'node:path'
import {Readable, Transform} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {setTimeout as sleep} from 'node:timers/promises'

/** @typedef {{url: string, size: number, sha256: string}} ArchivePin */

/** The downloads tried before the step fails. */
export const ARCHIVE_ATTEMPTS = 3

/** The wait before the next download. */
export const ARCHIVE_RETRY_SECONDS = 15

/**
 * Verify and unpack a pinned ZIP before replacing the destination. The caller prepares the extracted package before
 * the swap. If the swap fails, restore the previous package or leave it in staging and report its location.
 *
 * @param {object} options
 * @param {string} options.destination
 * @param {string} options.label
 * @param {string} options.stagingName
 * @param {ArchivePin} options.pinned
 * @param {number} options.attemptSeconds
 * @param {number} options.unpackSeconds
 * @param {(unpacked: string) => string} options.prepare
 * @param {number} [options.retrySeconds]
 * @param {(from: string, to: string) => void} [options.rename]
 * @param {(line: string) => void} [options.log]
 */
export async function installArchive({
  destination,
  label,
  stagingName,
  pinned,
  attemptSeconds,
  unpackSeconds,
  prepare,
  retrySeconds = ARCHIVE_RETRY_SECONDS,
  rename = renameSync,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  // On the SDK's filesystem, so the swap is two renames. `sdkmanager` skips directories that start with a dot.
  // `mkdtemp` makes it readable by its owner only.
  const staging = mkdtempSync(
    join(dirname(destination), `.thumbjar-${stagingName}-`),
  )
  let keepStaging = false
  try {
    const archive = join(staging, 'archive.zip')
    for (let attempt = 1; ; attempt++) {
      try {
        await download({file: archive, pinned, label, attemptSeconds})
        break
      } catch (error) {
        rmSync(archive, {force: true})
        if (attempt >= ARCHIVE_ATTEMPTS) {
          throw error
        }
        log(
          `${label} archive download failed (${attempt}): ${describe(error)}, retrying`,
        )
        await sleep(retrySeconds * 1000)
      }
    }

    const unpacked = join(staging, 'unpacked')
    const unzip = spawnSync('unzip', ['-q', archive, '-d', unpacked], {
      stdio: ['ignore', 'inherit', 'inherit'],
      timeout: unpackSeconds * 1000,
      killSignal: 'SIGKILL',
    })
    if (unzip.status !== 0) {
      throw new Error(
        `unzip of the verified ${label} archive failed: ${unzip.error?.message ?? `status ${unzip.status}, signal ${unzip.signal}`}`,
      )
    }
    rmSync(archive)
    const staged = prepare(unpacked)

    const backup = join(staging, 'previous')
    const hadPrevious = existsSync(destination)
    if (hadPrevious) {
      rename(destination, backup)
    }
    try {
      rename(staged, destination)
    } catch (error) {
      if (hadPrevious) {
        try {
          rename(backup, destination)
        } catch (restoreError) {
          keepStaging = true
          throw new Error(
            `moving the pinned ${label} into ${destination} failed (${describe(error)}), and so did restoring the previous one, which is still at ${backup}`,
            {cause: restoreError},
          )
        }
      }
      throw error
    }
  } finally {
    if (!keepStaging) {
      rmSync(staging, {recursive: true, force: true})
    }
  }
}

/**
 * Stream `url` into `file`, a new file only its owner can read, counting and hashing on the way. Stops as soon as
 * the body passes the pinned size, and throws unless the size and checksum match the pin exactly.
 *
 * @param {{file: string, pinned: ArchivePin, label: string, attemptSeconds: number}} options
 */
async function download({file, pinned, label, attemptSeconds}) {
  const signal = AbortSignal.timeout(attemptSeconds * 1000)
  const response = await fetch(pinned.url, {signal})
  if (!response.ok || response.body === null) {
    const error = new Error(
      `${label} archive download failed: ${response.status} ${response.statusText} from ${answeringUrl(response)}`,
    )
    // Frees the connection before the next attempt. The status is the error to report, so a failed cancel is dropped.
    await response.body?.cancel().catch(() => {})
    throw error
  }
  const hash = createHash('sha256')
  let size = 0
  const count = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length
      if (size > pinned.size) {
        callback(
          new Error(
            `${label} archive is over its pinned size of ${pinned.size} bytes, stopped at ${size}`,
          ),
        )
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  await pipeline(
    // @ts-expect-error Node's web stream types differ from the DOM ones `fetch` is typed with.
    Readable.fromWeb(response.body),
    count,
    createWriteStream(file, {flags: 'wx', mode: 0o600}),
    {signal},
  )
  if (size !== pinned.size) {
    throw new Error(
      `${label} archive size ${size} bytes, expected ${pinned.size}`,
    )
  }
  const digest = hash.digest('hex')
  if (digest !== pinned.sha256) {
    throw new Error(
      `${label} archive sha256 ${digest}, expected ${pinned.sha256}`,
    )
  }
}

/**
 * The URL that answered, after redirects, without its query.
 *
 * @param {Response} response
 */
function answeringUrl(response) {
  if (response.url === '') {
    return '(no URL)'
  }
  const url = new URL(response.url)
  return `${url.origin}${url.pathname}`
}

/** @param {unknown} error */
function describe(error) {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error)
}
