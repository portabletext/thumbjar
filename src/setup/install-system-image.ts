import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {dirname, join} from 'node:path'
import {
  ARCHIVE_ATTEMPTS,
  ARCHIVE_RETRY_SECONDS,
  installArchive,
} from './install-archive.mjs'
import pins from './system-image-pin.json' with {type: 'json'}

type Host = keyof (typeof pins)['36']['archives']

// To move a pin, use Google's sys-img2-3.xml in the archive directory for the revision, extension, licence and size.
// Stream the ZIP through SHA-256 and compare its size and SHA-1 with the repository entry before recording the pin.
export function systemImagePin(api: string, host: Host) {
  if (!Object.hasOwn(pins, api)) {
    return undefined
  }
  const {revision, extension, archives} = pins[api as keyof typeof pins]
  const abi = host === 'darwin-arm64' ? 'arm64-v8a' : 'x86_64'
  const name = `system-images;android-${api};google_apis_playstore;${abi}`
  return {api, abi, name, revision, extension, ...archives[host]}
}

type SystemImagePin = NonNullable<ReturnType<typeof systemImagePin>>

export function imageRevision(directory: string): string | undefined {
  const properties = join(directory, 'source.properties')
  if (!existsSync(properties) || !existsSync(join(directory, 'system.img'))) {
    return undefined
  }
  return /^Pkg\.Revision[ \t]*=[ \t]*(.*)$/m
    .exec(readFileSync(properties, 'utf8'))?.[1]
    ?.trim()
}

/** Register a verified image or repair a matching image that has no SDK package metadata. */
export function registerSystemImage(
  directory: string,
  pin: SystemImagePin,
): void {
  const file = join(directory, 'package.xml')
  if (existsSync(file)) {
    return
  }
  writeFileSync(
    file,
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<repo:repository xmlns:repo="http://schemas.android.com/repository/android/common/02" xmlns:sys-img="http://schemas.android.com/sdk/android/repo/sys-img2/03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<localPackage path="${pin.name}" obsolete="false">` +
      '<type-details xsi:type="sys-img:sysImgDetailsType">' +
      `<api-level>${pin.api}</api-level><extension-level>${pin.extension}</extension-level><base-extension>true</base-extension>` +
      '<tag><id>google_apis_playstore</id><display>Google Play</display></tag>' +
      '<vendor><id>google</id><display>Google Inc.</display></vendor>' +
      `<abi>${pin.abi}</abi></type-details>` +
      `<revision><major>${pin.revision}</major></revision>` +
      `<display-name>Google Play ${pin.abi} System Image</display-name>` +
      '<dependencies><dependency path="emulator"/></dependencies>' +
      '</localPackage></repo:repository>\n',
  )
}

export const ARCHIVE_ATTEMPT_SECONDS = 900
export const UNPACK_SECONDS = 300

export const TIMED_STAGES_SECONDS =
  ARCHIVE_ATTEMPTS * ARCHIVE_ATTEMPT_SECONDS +
  (ARCHIVE_ATTEMPTS - 1) * ARCHIVE_RETRY_SECONDS +
  UNPACK_SECONDS

export async function installSystemImage(
  destination: string,
  pinned: SystemImagePin,
  log: (line: string) => void,
  retrySeconds?: number,
): Promise<void> {
  const parent = dirname(destination)
  mkdirSync(parent, {recursive: true})
  for (const entry of readdirSync(parent, {withFileTypes: true})) {
    if (
      !entry.isDirectory() ||
      !entry.name.startsWith('.thumbjar-system-image-')
    ) {
      continue
    }
    const owner = /^\.thumbjar-system-image-(\d+)-/.exec(entry.name)
    if (owner) {
      try {
        process.kill(Number(owner[1]), 0)
        continue
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EPERM') {
          continue
        }
        if (code !== 'ESRCH') {
          throw error
        }
      }
    }
    const staging = join(parent, entry.name)
    const previous = join(staging, 'previous')
    // An interruption between the two renames can leave the installed image here.
    if (!existsSync(destination) && existsSync(previous)) {
      renameSync(previous, destination)
    }
    rmSync(staging, {recursive: true, force: true})
  }
  await installArchive({
    destination,
    label: 'Android system image',
    stagingName: `system-image-${process.pid}`,
    pinned,
    attemptSeconds: ARCHIVE_ATTEMPT_SECONDS,
    unpackSeconds: UNPACK_SECONDS,
    ...(retrySeconds === undefined ? {} : {retrySeconds}),
    log,
    prepare(unpacked) {
      const staged = join(unpacked, pinned.abi)
      if (imageRevision(staged) !== String(pinned.revision)) {
        throw new Error(
          `The verified Android system image archive must contain ${pinned.abi}/system.img and source.properties at revision ${pinned.revision}.`,
        )
      }
      registerSystemImage(staged, pinned)
      return staged
    },
  })
}
