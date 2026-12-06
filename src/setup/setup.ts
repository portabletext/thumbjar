// `thumbjar setup`: checks what it cannot install, KVM on Linux among them, then installs into the Android SDK what
// `thumbjar run` boots, the pinned emulator, platform-tools and the Play Store system image, creates the `thumbjar` AVD
// and fetches the uiautomator2 server jar the driver installs on the device. CI runs it as a plain step, so CI boots the
// same AVD. Each item already in place is only checked, so a second run changes nothing.

import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter, dirname, join, relative, resolve} from 'node:path'
import {
  COMMAND_KILL_SECONDS,
  FETCH_U2_JAR_WORST_SECONDS,
  KILL_GRACE_SECONDS,
  U2_JAR_ATTEMPTS,
  U2_JAR_RETRY_SECONDS,
} from '../device/budget.ts'
import {ensureJar} from '../device/u2-jar.ts'
import {errorRepr} from '../device/util.ts'
import {execute} from '../process.ts'
import {emulatorMismatch} from './emulator-check.ts'
import {
  TIMED_STAGES_SECONDS as EMULATOR_INSTALL_SECONDS,
  emulatorPin,
  installEmulator as installPinnedEmulator,
} from './install-emulator.mjs'
import {
  TIMED_STAGES_SECONDS as IMAGE_INSTALL_SECONDS,
  imageRevision,
  installSystemImage,
  registerSystemImage,
  systemImagePin,
} from './install-system-image.ts'
import {type KvmAccess, type Sudo, KVM_WORST_SECONDS, kvm} from './kvm.ts'
import {registerEmulator} from './register-emulator.ts'

/** The AVD `thumbjar setup` creates, and `thumbjar run` reuses when one of its emulators is running and boots when none is. */
export const AVD = 'thumbjar'

/**
 * The directory `thumbjar setup` creates the AVD in and `thumbjar run`'s emulator lists and boots it from, by
 * thumbjar's own rule: `ANDROID_AVD_HOME`, else `avd` in `ANDROID_USER_HOME`, else `~/.android/avd`. It is not the
 * emulator's lookup, which passes over an `ANDROID_AVD_HOME` that is not an existing directory and tries other roots,
 * such as `ANDROID_PREFS_ROOT` and `ANDROID_SDK_HOME`. So setup creates the directory, and run boots nothing when it
 * does not exist, and both pass it to the tool as `ANDROID_AVD_HOME`, so neither falls back to its own choice:
 * cmdline-tools' `avdmanager` ignores an `ANDROID_AVD_HOME` that does not exist yet and puts AVDs under
 * `XDG_CONFIG_HOME` when that is set, as on GitHub's ubuntu-24.04 runner. Once setup has created it, the directory
 * takes precedence over any AVD folder the emulator used before.
 */
export function avdHome(): string {
  return resolve(
    process.env.ANDROID_AVD_HOME ||
      join(process.env.ANDROID_USER_HOME || join(homedir(), '.android'), 'avd'),
  )
}

/**
 * The device profile, RAM, cores and VM heap of the AVD, those thumbjar's CI gave its emulator runner before it used
 * this AVD. The emulator reads the heap as `vm.heapSize`.
 */
const PROFILE = 'pixel_6'
const AVD_CONFIG = {
  'hw.ramSize': '4096',
  'hw.cpu.ncore': '4',
  'vm.heapSize': '512',
}

/** `java -version` answers at once; this bounds a stub that hangs. */
export const JAVA_VERSION_SECONDS = 30

/**
 * The limit per `sdkmanager` call, including time to accept licences.
 */
export const SDKMANAGER_SECONDS = 1800

/** Install platform-tools and accept the system image licence. */
export const SDKMANAGER_CALL_COUNT = 2

/** `avdmanager create avd`, which only writes the AVD's files. */
export const AVDMANAGER_SECONDS = 120

/** Timed setup stages across supported hosts, including the optional KVM rule. */
export const SETUP_WORST_SECONDS =
  JAVA_VERSION_SECONDS +
  SDKMANAGER_CALL_COUNT * SDKMANAGER_SECONDS +
  AVDMANAGER_SECONDS +
  4 * (COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) +
  KVM_WORST_SECONDS +
  EMULATOR_INSTALL_SECONDS +
  IMAGE_INSTALL_SECONDS +
  FETCH_U2_JAR_WORST_SECONDS

type Host = 'darwin-arm64' | 'linux-x64'

type Dependencies = {
  platform?: NodeJS.Platform
  arch?: string
  installEmulator?: typeof installPinnedEmulator
  imageRetrySeconds?: number
  sdkmanagerSeconds?: number
  avdmanagerSeconds?: number
  kvmAccess?: () => KvmAccess
  sudo?: Sudo
  jar?: () => Promise<{path: string; downloaded: boolean}>
  jarRetrySeconds?: number
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

/** Sets up the host for `thumbjar run` and resolves with the exit status. */
export async function setup(
  options: {api: string; withKvm: boolean},
  dependencies: Dependencies = {},
): Promise<number> {
  const platform = dependencies.platform ?? process.platform
  const arch = dependencies.arch ?? process.arch
  const installEmulator = dependencies.installEmulator ?? installPinnedEmulator
  const sdkmanagerSeconds = dependencies.sdkmanagerSeconds ?? SDKMANAGER_SECONDS
  const avdmanagerSeconds = dependencies.avdmanagerSeconds ?? AVDMANAGER_SECONDS
  const out = dependencies.stdout ?? ((text) => process.stdout.write(text))
  const err = dependencies.stderr ?? ((text) => process.stderr.write(text))
  const ok = (line: string) => out(`✓ ${line}\n`)
  const fail = (lines: string[]) => err(`✗ ${lines.join('\n  ')}\n`)

  const host = `${platform}-${arch}`
  if (host !== 'darwin-arm64' && host !== 'linux-x64') {
    fail([
      `thumbjar setup supports macOS on Apple Silicon (arm64) and Linux x86_64, not ${platform} ${arch}.`,
    ])
    return 1
  }
  const imagePin = systemImagePin(options.api, host)
  if (imagePin === undefined) {
    fail([
      `Android API ${options.api} has no pinned Play Store image. Use --api 34, 35 or 36.`,
    ])
    return 1
  }
  const image = imagePin.name
  const sdk =
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    (host === 'darwin-arm64'
      ? join(homedir(), 'Library', 'Android', 'sdk')
      : join(homedir(), 'Android', 'Sdk'))
  const imageDirectory = join(sdk, ...image.split(';'))
  const installedRevision = imageRevision(imageDirectory)
  const imageMatches = installedRevision === String(imagePin.revision)
  const env = {...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk}

  // What thumbjar cannot install: Java and the SDK's command-line tools. Every one missing is listed before it stops.
  let blocked = false
  const java = await javaMajor(env)
  if (java !== undefined && java >= 17) {
    ok(`Java ${java}`)
  } else {
    blocked = true
    fail([
      java === undefined
        ? 'Java 17 or later is missing (sdkmanager and avdmanager need it). Install it with:'
        : `Java ${java} is too old: sdkmanager and avdmanager need Java 17 or later. Install it with:`,
      `  ${JAVA_INSTALL[host]}`,
      'Then open a new terminal so java is on PATH.',
    ])
  }
  const sdkTools = join(sdk, 'cmdline-tools', 'latest', 'bin')
  const tools = commandLineTools(sdkTools)
  if (!tools) {
    blocked = true
    fail([
      `The Android SDK command-line tools (sdkmanager, avdmanager) are missing from ${sdkTools} and PATH. Install them with:`,
      ...TOOLS_INSTALL[host](sdk),
    ])
  } else if (!inside(sdk, tools.sdkmanager) || !inside(sdk, tools.avdmanager)) {
    // avdmanager looks for system images under its own SDK, so tools from another SDK cannot create the AVD.
    blocked = true
    fail([
      `The sdkmanager and avdmanager on PATH, in ${dirname(tools.avdmanager)}, are not in the Android SDK at ${sdk}, and avdmanager finds system images only in its own SDK. Install the SDK's own command-line tools with:`,
      ...TOOLS_INSTALL[host](sdk),
    ])
  } else {
    ok(`sdkmanager ${tools.sdkmanager}`)
    ok(`avdmanager ${tools.avdmanager}`)
  }
  // KVM, on Linux. With --with-kvm, setup changes the host here, before anything else, so a failed change leaves the
  // SDK untouched.
  const kvmReady = await kvm(
    {platform, withKvm: options.withKvm},
    {
      ...(dependencies.kvmAccess === undefined
        ? {}
        : {access: dependencies.kvmAccess}),
      ...(dependencies.sudo === undefined ? {} : {sudo: dependencies.sudo}),
      out,
      ok,
      fail,
    },
  )
  if (!kvmReady) {
    blocked = true
  }
  // Check for unzip before downloading either pinned archive.
  const pinned = emulatorPin(platform, arch)
  if (
    (!imageMatches || emulatorBuild(sdk) !== pinned.build) &&
    onPath('unzip') === undefined
  ) {
    blocked = true
    fail([
      'unzip is missing (thumbjar unpacks the Android archives with it). Install it with:',
      `  ${UNZIP_INSTALL[host]}`,
    ])
  }
  if (blocked || !tools) {
    return 1
  }

  // Check the existing AVD before installing anything it could boot.
  const avds = avdHome()
  const config = join(avds, `${AVD}.avd`, 'config.ini')
  const sysdir = `${image.split(';').join('/')}/`
  const avdExists = existsSync(join(avds, `${AVD}.ini`))
  // An AVD folder without its .ini, left by an interrupted create or delete, is not listed by the emulator and
  // avdmanager cannot delete it.
  if (!avdExists && existsSync(join(avds, `${AVD}.avd`))) {
    fail([
      `${join(avds, `${AVD}.avd`)} has no ${AVD}.ini beside it, so the emulator does not list it and avdmanager cannot delete it.`,
      'Remove it and run thumbjar setup again:',
      `  rm -r ${join(avds, `${AVD}.avd`)}`,
    ])
    return 1
  }
  if (avdExists) {
    const found = existsSync(config)
      ? /^image\.sysdir\.1\s*=\s*(.*)$/m.exec(readFileSync(config, 'utf8'))?.[1]
      : undefined
    const mismatch =
      found?.trim() !== sysdir
        ? `AVD ${AVD} is on ${found?.trim() || 'no system image'}, not ${image}.`
        : imageMatches
          ? undefined
          : installedRevision === undefined
            ? `The system image revision used by AVD ${AVD} could not be verified. Setup requires revision ${imagePin.revision}.`
            : `The data for AVD ${AVD} was created on system image revision ${installedRevision}. Setup requires revision ${imagePin.revision}.`
    if (mismatch !== undefined) {
      fail([
        mismatch,
        'Delete it and run thumbjar setup again:',
        `  ANDROID_AVD_HOME=${avds} avdmanager delete avd --name ${AVD}`,
      ])
      return 1
    }
  }

  // Stop the launcher and the processes it started when sdkmanager reaches its deadline.
  const sdkmanagerOptions = {
    env,
    collect: false,
    seconds: sdkmanagerSeconds,
    killAfter: COMMAND_KILL_SECONDS,
    stdin: 'inherit' as const,
    stdout: (chunk: Buffer) => out(chunk.toString()),
    stderr: (chunk: Buffer) => err(chunk.toString()),
  }
  const adb = join(sdk, 'platform-tools', 'adb')
  if (!existsSync(adb)) {
    out('Installing platform-tools with sdkmanager\n')
    const result = await execute(
      tools.sdkmanager,
      [`--sdk_root=${sdk}`, 'platform-tools'],
      sdkmanagerOptions,
    )
    if (result.timedOut) {
      fail([
        `sdkmanager did not finish within ${duration(sdkmanagerSeconds)} installing platform-tools, so thumbjar stopped it.`,
      ])
      return 1
    }
    if (!existsSync(adb)) {
      fail([
        `sdkmanager exited with ${result.status}, and ${sdk} still lacks platform-tools. Its output above says why.`,
      ])
      return 1
    }
  }
  ok('platform-tools')

  const emulator = `emulator ${pinned.version} (build ${pinned.build})`
  const build = emulatorBuild(sdk)
  if (build === pinned.build) {
    ok(emulator)
  } else {
    out(
      `Installing ${emulator}${build === undefined ? '' : ` in place of build ${build}`}\n`,
    )
    await installEmulator({sdk, pinned, log: (line) => out(`${line}\n`)})
    // Nothing installs an emulator after setup, so this is the check `thumbjar run` boots on.
    const properties = join(sdk, 'emulator', 'source.properties')
    const mismatch = emulatorMismatch(
      existsSync(properties) ? readFileSync(properties, 'utf8') : undefined,
      pinned.build,
    )
    if (mismatch !== undefined) {
      fail([`${join(sdk, 'emulator')} after installing it: ${mismatch}.`])
      return 1
    }
    ok(emulator)
  }
  // Also when the pinned build was already there, so an SDK an earlier setup left unregistered can create the AVD.
  registerEmulator(sdk, pinned.version)

  const imageLabel = `${image} (revision ${imagePin.revision})`
  if (!imageMatches) {
    const licence = join(sdk, 'licenses', imagePin.licence)
    if (!existsSync(licence)) {
      out(
        `Reviewing Android SDK licences with sdkmanager for ${imagePin.licence}\n`,
      )
      const result = await execute(
        tools.sdkmanager,
        [`--sdk_root=${sdk}`, '--licenses'],
        sdkmanagerOptions,
      )
      if (result.timedOut) {
        fail([
          `sdkmanager did not finish within ${duration(sdkmanagerSeconds)} reviewing ${imagePin.licence}, so thumbjar stopped it.`,
        ])
        return 1
      }
      if (!existsSync(licence)) {
        fail([
          `Installing ${imageLabel} requires the Android SDK licence ${imagePin.licence}. Run setup again and accept it when sdkmanager prompts. In CI, run \`yes | sdkmanager --licenses\` first.`,
        ])
        return 1
      }
    }
    out(
      `Installing ${imageLabel}${installedRevision === undefined ? '' : ` in place of revision ${installedRevision}`}\n`,
    )
    try {
      await installSystemImage(
        imageDirectory,
        imagePin,
        (line) => out(`${line}\n`),
        dependencies.imageRetrySeconds,
      )
    } catch (error) {
      fail([`Could not install ${imageLabel}. ${errorRepr(error)}`])
      return 1
    }
  }
  registerSystemImage(imageDirectory, imagePin)
  ok(imageLabel)

  if (!avdExists) {
    out(
      `Creating AVD ${AVD}: ${PROFILE}, ${AVD_CONFIG['hw.ramSize']} MB RAM, ${AVD_CONFIG['hw.cpu.ncore']} cores\n`,
    )
    // avdmanager takes ANDROID_AVD_HOME only once the directory exists. "no" answers "Do you wish to create a custom
    // hardware profile?", which `--device` already skips.
    mkdirSync(avds, {recursive: true})
    const result = await execute(
      tools.avdmanager,
      ['create', 'avd', '--name', AVD, '--package', image, '--device', PROFILE],
      {
        env: {...env, ANDROID_AVD_HOME: avds},
        collect: false,
        seconds: avdmanagerSeconds,
        killAfter: COMMAND_KILL_SECONDS,
        stdin: {text: 'no\n'},
        stdout: (chunk) => out(chunk.toString()),
        stderr: (chunk) => err(chunk.toString()),
      },
    )
    if (result.timedOut) {
      fail([
        `avdmanager did not finish within ${duration(avdmanagerSeconds)} creating AVD ${AVD} in ${avds}, so thumbjar stopped it.`,
      ])
      return 1
    }
    if (result.status !== 0 || !existsSync(config)) {
      fail([
        `avdmanager exited with ${result.status} without creating AVD ${AVD} in ${avds}. Its output above says why.`,
      ])
      return 1
    }
    const kept = readFileSync(config, 'utf8')
      .split('\n')
      .filter(
        (line) => line !== '' && !(line.split('=')[0]!.trim() in AVD_CONFIG),
      )
    writeFileSync(
      config,
      [
        ...kept,
        ...Object.entries(AVD_CONFIG).map(([key, value]) => `${key}=${value}`),
        '',
      ].join('\n'),
    )
  }
  ok(`AVD ${AVD} (${image})`)

  // The uiautomator2 server jar, which the driver pushes to the device, into the calling package's cache, so no test
  // pays for its download. The driver fetches it itself when it is missing, so a run without setup still works.
  const jar = dependencies.jar ?? (() => ensureJar())
  const retrySeconds = dependencies.jarRetrySeconds ?? U2_JAR_RETRY_SECONDS
  for (let attempt = 1; ; attempt++) {
    try {
      const {path, downloaded} = await jar()
      ok(`uiautomator2 server jar ${path}${downloaded ? ', downloaded' : ''}`)
      break
    } catch (error) {
      if (attempt >= U2_JAR_ATTEMPTS) {
        fail([
          `The uiautomator2 server jar did not download after ${U2_JAR_ATTEMPTS} tries: ${errorRepr(error)}`,
        ])
        return 1
      }
      out(
        `u2.jar download failed (${attempt}): ${errorRepr(error)}, retrying\n`,
      )
      // The host's 504s come several in a row, so the next try waits past them.
      await new Promise((resolve) => setTimeout(resolve, retrySeconds * 1000))
    }
  }

  return 0
}

const JAVA_INSTALL: Record<Host, string> = {
  'darwin-arm64': 'brew install --cask temurin@21',
  'linux-x64': 'sudo apt install openjdk-21-jdk-headless',
}

const UNZIP_INSTALL: Record<Host, string> = {
  'darwin-arm64': 'brew install unzip',
  'linux-x64': 'sudo apt install unzip',
}

const TOOLS_INSTALL: Record<Host, (sdk: string) => string[]> = {
  'darwin-arm64': (sdk) => [
    '  brew install --cask android-commandlinetools',
    '  export ANDROID_HOME="$(brew --prefix)/share/android-commandlinetools"',
    `or in Android Studio: Settings > Languages & Frameworks > Android SDK > SDK Tools > tick "Android SDK Command-line Tools (latest)" (SDK location ${sdk}).`,
  ],
  'linux-x64': (sdk) => [
    '  Download "Command line tools only" for Linux from https://developer.android.com/studio#command-line-tools-only',
    `  and unzip it so that ${join(sdk, 'cmdline-tools', 'latest', 'bin', 'sdkmanager')} exists.`,
  ],
}

/**
 * The major version of the Java that `sdkmanager` and `avdmanager` run, the one in `JAVA_HOME` or else on PATH, or
 * `undefined` when there is none. macOS's `/usr/bin/java` stub prints no version without a JDK.
 */
async function javaMajor(env: NodeJS.ProcessEnv): Promise<number | undefined> {
  const java = env.JAVA_HOME
    ? join(env.JAVA_HOME, 'bin', 'java')
    : onPath('java')
  if (java === undefined || !executable(java)) {
    return undefined
  }
  const result = await execute(java, ['-version'], {
    env,
    group: false,
    seconds: JAVA_VERSION_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
  })
  const version = /version "([^"]+)"/.exec(
    `${result.stderr}${result.stdout}`,
  )?.[1]
  if (version === undefined) {
    return undefined
  }
  const [first, second] = version.split(/[.\-+_]/).map(Number)
  return first === 1 ? second : first
}

/** `sdkmanager` and `avdmanager` from the SDK's own command-line tools, else both from PATH. */
function commandLineTools(
  sdkTools: string,
): {sdkmanager: string; avdmanager: string} | undefined {
  const sdkmanager = join(sdkTools, 'sdkmanager')
  const avdmanager = join(sdkTools, 'avdmanager')
  if (executable(sdkmanager) && executable(avdmanager)) {
    return {sdkmanager, avdmanager}
  }
  const onPathSdkmanager = onPath('sdkmanager')
  const onPathAvdmanager = onPath('avdmanager')
  return onPathSdkmanager && onPathAvdmanager
    ? {sdkmanager: onPathSdkmanager, avdmanager: onPathAvdmanager}
    : undefined
}

/** Whether `file`, its links resolved, is in `sdk`. */
function inside(sdk: string, file: string): boolean {
  try {
    return !relative(realpathSync(sdk), realpathSync(file)).startsWith('..')
  } catch {
    return false
  }
}

/** The `Pkg.BuildId` of the SDK's emulator, or `undefined` when it has none. */
function emulatorBuild(sdk: string): string | undefined {
  const properties = join(sdk, 'emulator', 'source.properties')
  return existsSync(properties)
    ? /^Pkg\.BuildId\s*=\s*(.*)$/m
        .exec(readFileSync(properties, 'utf8'))?.[1]
        ?.trim()
    : undefined
}

function onPath(name: string): string | undefined {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter((directory) => directory !== '')
    .map((directory) => join(directory, name))
    .find(executable)
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** `seconds` in whole minutes when it is, else in seconds. */
function duration(seconds: number): string {
  const [count, unit] =
    seconds % 60 === 0 ? [seconds / 60, 'minute'] : [seconds, 'second']
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}
