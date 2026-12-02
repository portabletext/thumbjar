// `thumbjar setup`: checks what it cannot install, then installs into the Android SDK what `thumbjar run` boots, the
// pinned emulator, platform-tools and the Play Store system image, and creates the `thumbjar` AVD the way the Android
// action's emulator runner creates its AVD. Each item already in place is only checked, so a second run changes
// nothing.

import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter, dirname, join, relative} from 'node:path'
import {
  emulatorPin,
  installEmulator as installPinnedEmulator,
} from '../../android/install-emulator.mjs'
import {COMMAND_KILL_SECONDS} from '../device/budget.ts'
import {execute} from '../process.ts'
import {registerEmulator} from './register-emulator.ts'

/** The AVD `thumbjar setup` creates, and `thumbjar run` reuses when one of its emulators is running and boots when none is. */
export const AVD = 'thumbjar'

/** The device profile, RAM, cores and heap the Android action gives its emulator runner. */
const PROFILE = 'pixel_6'
const AVD_CONFIG = {
  'hw.ramSize': '4096',
  'hw.cpu.ncore': '4',
  'vm.heapSize': '512',
}

/** `java -version` answers at once; this bounds a stub that hangs. */
const JAVA_VERSION_SECONDS = 30

type Host = 'darwin-arm64' | 'linux-x64'

type Dependencies = {
  platform?: NodeJS.Platform
  arch?: string
  installEmulator?: typeof installPinnedEmulator
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

/** Sets up the host for `thumbjar run` and resolves with the exit status. */
export async function setup(
  options: {api: string},
  dependencies: Dependencies = {},
): Promise<number> {
  const platform = dependencies.platform ?? process.platform
  const arch = dependencies.arch ?? process.arch
  const installEmulator = dependencies.installEmulator ?? installPinnedEmulator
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
  const abi = host === 'darwin-arm64' ? 'arm64-v8a' : 'x86_64'
  const image = `system-images;android-${options.api};google_apis_playstore;${abi}`
  const sdk =
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    (host === 'darwin-arm64'
      ? join(homedir(), 'Library', 'Android', 'sdk')
      : join(homedir(), 'Android', 'Sdk'))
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
  if (blocked || !tools) {
    return 1
  }

  // The SDK packages, installed in one `sdkmanager` call, which asks to accept any licence not yet accepted.
  const packages = [
    {name: 'platform-tools', file: join(sdk, 'platform-tools', 'adb')},
    {name: image, file: join(sdk, ...image.split(';'), 'system.img')},
  ]
  const missing = packages.filter(({file}) => !existsSync(file))
  for (const {name} of packages) {
    if (!missing.some((item) => item.name === name)) {
      ok(name)
    }
  }
  if (missing.length > 0) {
    const names = missing.map(({name}) => name)
    out(`Installing ${list(names)} with sdkmanager\n`)
    const result = await execute(
      tools.sdkmanager,
      [`--sdk_root=${sdk}`, ...names],
      {
        env,
        group: false,
        collect: false,
        killAfter: COMMAND_KILL_SECONDS,
        stdin: 'inherit',
        stdout: (chunk) => out(chunk.toString()),
        stderr: (chunk) => err(chunk.toString()),
      },
    )
    const still = missing.filter(({file}) => !existsSync(file))
    if (still.length > 0) {
      fail([
        `sdkmanager exited with ${result.status}, and ${sdk} still lacks ${list(still.map(({name}) => name))}. Its output above says why.`,
      ])
      return 1
    }
    for (const name of names) {
      ok(name)
    }
  }

  // The pinned emulator goes in after the packages, so it replaces any emulator `sdkmanager` installed for the image.
  const pinned = emulatorPin(platform, arch)
  const emulator = `emulator ${pinned.version} (build ${pinned.build})`
  const build = emulatorBuild(sdk)
  if (build === pinned.build) {
    ok(emulator)
  } else {
    out(
      `Installing ${emulator}${build === undefined ? '' : ` in place of build ${build}`}\n`,
    )
    await installEmulator({sdk, pinned, log: (line) => out(`${line}\n`)})
    if (emulatorBuild(sdk) !== pinned.build) {
      fail([
        `${join(sdk, 'emulator')} is not build ${pinned.build} after installing it.`,
      ])
      return 1
    }
    ok(emulator)
  }
  // Also when the pinned build was already there, so an SDK an earlier setup left unregistered can create the AVD.
  registerEmulator(sdk, pinned.version)

  // The AVD. One that already exists is never changed, only checked to be on the image `thumbjar run` expects.
  const avds =
    process.env.ANDROID_AVD_HOME ||
    join(process.env.ANDROID_USER_HOME || join(homedir(), '.android'), 'avd')
  const config = join(avds, `${AVD}.avd`, 'config.ini')
  const sysdir = `${image.split(';').join('/')}/`
  if (existsSync(join(avds, `${AVD}.ini`))) {
    const found = existsSync(config)
      ? /^image\.sysdir\.1\s*=\s*(.*)$/m.exec(readFileSync(config, 'utf8'))?.[1]
      : undefined
    if (found?.trim() !== sysdir) {
      fail([
        `AVD ${AVD} is on ${found?.trim() || 'no system image'}, not ${image}.`,
        'Delete it and run thumbjar setup again:',
        `  avdmanager delete avd --name ${AVD}`,
      ])
      return 1
    }
  } else {
    out(
      `Creating AVD ${AVD}: ${PROFILE}, ${AVD_CONFIG['hw.ramSize']} MB RAM, ${AVD_CONFIG['hw.cpu.ncore']} cores\n`,
    )
    // "no" answers "Do you wish to create a custom hardware profile?".
    const result = await execute(
      tools.avdmanager,
      ['create', 'avd', '--name', AVD, '--package', image, '--device', PROFILE],
      {
        env,
        group: false,
        collect: false,
        killAfter: COMMAND_KILL_SECONDS,
        stdin: {text: 'no\n'},
        stdout: (chunk) => out(chunk.toString()),
        stderr: (chunk) => err(chunk.toString()),
      },
    )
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

  // `thumbjar run` calls adb and emulator by name. They are checked last, since setup installs them.
  const commands = [
    {name: 'adb', directory: join(sdk, 'platform-tools')},
    {name: 'emulator', directory: join(sdk, 'emulator')},
  ]
  const absent = commands.filter(({name}) => onPath(name) === undefined)
  if (absent.length > 0) {
    fail([
      `${list(absent.map(({name}) => name))} ${absent.length === 1 ? 'is' : 'are'} not on PATH. thumbjar run calls adb and emulator by name, so put the SDK's tools on PATH, for example in your shell profile:`,
      `  export PATH="${absent.map(({directory}) => directory).join(':')}:$PATH"`,
    ])
    return 1
  }
  for (const {name} of commands) {
    ok(`${name} ${onPath(name)}`)
  }
  return 0
}

const JAVA_INSTALL: Record<Host, string> = {
  'darwin-arm64': 'brew install --cask temurin@21',
  'linux-x64': 'sudo apt install openjdk-21-jdk-headless',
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

function list(names: string[]): string {
  return names.length === 1
    ? names[0]!
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
