// `thumbjar setup ios`: checks what it cannot install, a full Xcode, an iOS runtime and the `webdriverio` peer
// dependency among them, then creates the `thumbjar` simulator and installs the pinned Appium and XCUITest driver
// into `~/.thumbjar/appium`. Appium goes there, not into `~/.appium`, so setup never changes the Appium the user
// installed themselves. Each item already in place is only checked, so a second run changes nothing.

import {randomUUID} from 'node:crypto'
import {existsSync, mkdirSync, readdirSync, renameSync, rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {homedir} from 'node:os'
import {dirname, join} from 'node:path'
import {COMMAND_KILL_SECONDS} from '../device/budget.ts'
import {simulatorForm, simulatorName, type IosForm} from '../ios/form.ts'
import {execute} from '../process.ts'
import {installedVersion} from '../run/ios/appium.ts'
import {validatedRunner, wdaTarget} from '../run/ios/wda.ts'
import pin from './appium-pin.json' with {type: 'json'}
import {duration, onPath} from './tools.ts'

/** The simulator `thumbjar setup ios` creates, as `thumbjar` is the AVD `thumbjar setup android` creates. */
export const SIMULATOR = simulatorName('phone')

/** The Appium server and XCUITest driver this thumbjar release pins. */
export const APPIUM = pin

/** `xcode-select -p` answers at once; this bounds a stub that hangs. */
const XCODE_SELECT_SECONDS = 30

/** Each `xcrun simctl` call that does not boot a simulator, as in the iOS CI script. */
const SIMCTL_SECONDS = 300

/** Each Appium or driver install, driver removal and WebDriverAgent download. */
const INSTALL_SECONDS = 1800

const SELECT_XCODE = 'sudo xcode-select -s /Applications/Xcode.app'
const DOWNLOAD_RUNTIME = 'xcodebuild -downloadPlatform iOS'

type Dependencies = {
  tablet?: boolean
  platform?: NodeJS.Platform
  /** The architecture Node runs as, which Appium's download picks the WebDriverAgent archive by. */
  nodeArch?: string
  /** Resolves `webdriverio` from the project being set up, and throws when it is not installed there. */
  resolveWebdriverio?: () => string
  simctlSeconds?: number
  npmSeconds?: number
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

type DeviceType = {name: string; identifier: string; productFamily?: string}

type Device = {
  name: string
  udid: string
  isAvailable?: boolean
  availabilityError?: string
  deviceTypeIdentifier?: string
}

type Runtime = {
  identifier: string
  version: string
  platform?: string
  isAvailable?: boolean
  supportedDeviceTypes?: DeviceType[]
}

/** Sets up a Mac for `thumbjar run` on the iOS Simulator and resolves with the exit status. */
export async function setupIos(
  dependencies: Dependencies = {},
): Promise<number> {
  const platform = dependencies.platform ?? process.platform
  const simctlSeconds = dependencies.simctlSeconds ?? SIMCTL_SECONDS
  const npmSeconds = dependencies.npmSeconds ?? INSTALL_SECONDS
  const out = dependencies.stdout ?? ((text) => process.stdout.write(text))
  const err = dependencies.stderr ?? ((text) => process.stderr.write(text))
  const ok = (line: string) => out(`✓ ${line}\n`)
  const fail = (lines: string[]) => err(`✗ ${lines.join('\n  ')}\n`)

  if (platform !== 'darwin') {
    fail([
      `thumbjar setup ios runs on macOS, not ${platform}: the iOS Simulator comes with Xcode, which is macOS only.`,
    ])
    return 1
  }

  /** Runs `xcrun simctl` and parses its JSON, or reports why it could not and resolves `undefined`. */
  const simctl = async <Result>(
    args: string[],
    cannot: string,
  ): Promise<Result | undefined> => {
    const shown = `xcrun simctl ${args.join(' ')}`
    const result = await execute('xcrun', ['simctl', ...args], {
      seconds: simctlSeconds,
      killAfter: COMMAND_KILL_SECONDS,
    })
    if (result.timedOut) {
      fail([
        `\`${shown}\` did not finish within ${duration(simctlSeconds)}, so thumbjar stopped it.`,
      ])
      return undefined
    }
    const why =
      result.status === 0
        ? `printed no JSON, so thumbjar cannot ${cannot}`
        : `exited with ${result.status}, so thumbjar cannot ${cannot}`
    if (result.status === 0) {
      try {
        return JSON.parse(result.stdout) as Result
      } catch {}
    }
    fail([
      `\`${shown}\` ${why}. Check the Xcode install with:`,
      `  xcrun simctl ${args.slice(0, 2).join(' ')}`,
    ])
    return undefined
  }

  // What thumbjar cannot install: Xcode, an iOS runtime and the webdriverio peer dependency. Every one missing is
  // listed before it stops.
  let blocked = false
  const developer = await developerDirectory()
  if (developer === undefined) {
    blocked = true
    fail([
      'Xcode is missing: `xcode-select -p` names no developer directory. Install Xcode from the App Store, then select it with:',
      `  ${SELECT_XCODE}`,
    ])
  } else if (!existsSync(join(developer, 'Applications', 'Simulator.app'))) {
    blocked = true
    fail([
      `${developer} is the Command Line Tools, not a full Xcode, and the iOS Simulator comes with a full Xcode. Install Xcode from the App Store, then select it with:`,
      `  ${SELECT_XCODE}`,
    ])
  } else {
    ok(`Xcode ${developer}`)
  }

  // The runtimes, only with a full Xcode: without one there is no simctl to ask, and the Xcode line already says so.
  // `simctl` working at all is checked here, by the one call every later stage needs. The newest iOS one is the one
  // to create the simulator on.
  const runtimes = new Map<string, Runtime>()
  let newest: Runtime | undefined
  if (!blocked) {
    const listed = await simctl<{runtimes: Runtime[]}>(
      ['list', 'runtimes', 'available', '-j'],
      'read the installed iOS runtimes',
    )
    if (listed === undefined) {
      return 1
    }
    for (const runtime of listed.runtimes) {
      if (runtime.isAvailable === false) {
        continue
      }
      // Every platform's runtimes, since an existing simulator is listed under the one it is on, whichever that is.
      runtimes.set(runtime.identifier, runtime)
      if (
        runtime.platform === 'iOS' &&
        (newest === undefined || newer(runtime.version, newest.version))
      ) {
        newest = runtime
      }
    }
    if (newest === undefined) {
      blocked = true
      fail([
        'No iOS runtime is installed, so there is no simulator to type on. Install one with:',
        `  ${DOWNLOAD_RUNTIME}`,
      ])
    } else {
      ok(`iOS ${newest.version} runtime`)
    }
  }

  const resolveWebdriverio =
    dependencies.resolveWebdriverio ?? projectWebdriverio
  try {
    ok(`webdriverio ${resolveWebdriverio()}`)
  } catch {
    blocked = true
    fail([
      'webdriverio is missing (the iOS driver needs this optional peer dependency). Install it with:',
      '  npm install --save-dev webdriverio',
    ])
  }

  // npm installs Appium and the driver, so it is only needed when one of them is not at its pin.
  const root = join(homedir(), '.thumbjar', 'appium')
  const appiumHome = join(root, 'home')
  const appiumVersion = () =>
    installedVersion(join(root, 'node_modules', 'appium'))
  const driverVersion = () =>
    installedVersion(join(appiumHome, 'node_modules', pin.driver.package))
  if (
    (appiumVersion() !== pin.appium ||
      driverVersion() !== pin.driver.version) &&
    onPath('npm') === undefined
  ) {
    blocked = true
    fail([
      'npm is missing (thumbjar installs Appium and the XCUITest driver with it). It comes with Node; install Node 24 or later.',
    ])
  }
  if (blocked || newest === undefined) {
    return 1
  }

  // The simulator. A usable one that already exists is left as it is, whichever runtime it is on, so its keyboards
  // and its data survive a second setup. An unusable one is reported rather than removed: only its owner knows
  // whether what is on it still matters.
  const devices = await simctl<{devices: Record<string, Device[]>}>(
    ['list', 'devices', '-j'],
    'list the simulators',
  )
  if (devices === undefined) {
    return 1
  }
  const forms: IosForm[] = dependencies.tablet ? ['phone', 'tablet'] : ['phone']
  const listed = Object.entries(devices.devices).flatMap(([identifier, list]) =>
    list.map((device) => ({identifier, device})),
  )
  let types: {devicetypes: DeviceType[]} | undefined
  for (const form of forms) {
    const name = simulatorName(form)
    const existing = listed.find(({device}) => device.name === name)
    if (existing) {
      const {device} = existing
      const runtime = runtimes.get(existing.identifier)
      const conflict = (why: string) => {
        fail([
          `The simulator named ${name} (${device.udid}) ${why}. Remove it, then run thumbjar setup ios${form === 'tablet' ? ' --tablet' : ''} again:`,
          `  xcrun simctl delete ${device.udid}`,
        ])
        return 1
      }
      if (runtime === undefined) {
        return conflict('cannot run: its runtime is not installed')
      }
      const unusable = unusableSimulator(device, runtime, form)
      if (unusable !== undefined) {
        return conflict(unusable)
      }
      ok(`simulator ${name} (iOS ${runtime.version})`)
    } else {
      types ??= await simctl<{devicetypes: DeviceType[]}>(
        ['list', 'devicetypes', '-j'],
        'list the simulator device types',
      )
      if (types === undefined) {
        return 1
      }
      const supported = newest.supportedDeviceTypes
      const pick = form === 'phone' ? pickIphone : pickTablet
      const device = pick(
        types.devicetypes.filter(
          (type) =>
            supported === undefined ||
            supported.some((one) => one.identifier === type.identifier),
        ),
      )
      if (device === undefined) {
        fail([
          `The iOS ${newest.version} runtime supports no ${form === 'phone' ? 'iPhone' : 'iPad Pro 11-inch'}, so thumbjar cannot create the ${name} simulator. Install another iOS runtime with \`${DOWNLOAD_RUNTIME}\`.`,
        ])
        return 1
      }
      out(
        `Creating simulator ${name}: ${device.name} on iOS ${newest.version}\n`,
      )
      const result = await execute(
        'xcrun',
        ['simctl', 'create', name, device.identifier, newest.identifier],
        {
          seconds: simctlSeconds,
          killAfter: COMMAND_KILL_SECONDS,
          stderr: (chunk) => err(chunk.toString()),
        },
      )
      if (result.timedOut) {
        fail([
          `\`xcrun simctl create\` did not finish within ${duration(simctlSeconds)} creating the ${name} simulator, so thumbjar stopped it.`,
        ])
        return 1
      }
      if (result.status !== 0) {
        fail([
          `\`xcrun simctl create\` exited with ${result.status} without creating the ${name} simulator. Its output above says why.`,
        ])
        return 1
      }
      ok(`simulator ${name} (${device.name}, iOS ${newest.version})`)
    }
  }

  // Appium and its driver, in thumbjar's own directory, with APPIUM_HOME inside it so the driver install leaves the
  // user's ~/.appium alone.
  const streamed = {
    collect: false as const,
    killAfter: COMMAND_KILL_SECONDS,
    seconds: npmSeconds,
    stdout: (chunk: Buffer) => out(chunk.toString()),
    stderr: (chunk: Buffer) => err(chunk.toString()),
  }
  const found = appiumVersion()
  if (found !== pin.appium) {
    out(
      `Installing appium ${pin.appium} in ${root}${found === undefined ? '' : `, in place of ${found}`}\n`,
    )
    const result = await execute(
      'npm',
      ['install', '--prefix', root, `appium@${pin.appium}`],
      streamed,
    )
    if (result.timedOut) {
      fail([
        `npm did not finish within ${duration(npmSeconds)} installing appium@${pin.appium}, so thumbjar stopped it.`,
      ])
      return 1
    }
    if (appiumVersion() !== pin.appium) {
      fail([
        `npm exited with ${result.status}, and ${root} still has no appium ${pin.appium}. Its output above says why.`,
      ])
      return 1
    }
  }
  ok(`appium ${pin.appium}`)

  const driver = `${pin.driver.name} driver ${pin.driver.version}`
  const installed = driverVersion()
  const appium = (args: string[]) =>
    execute(join(root, 'node_modules', '.bin', 'appium'), args, {
      ...streamed,
      env: {...process.env, APPIUM_HOME: appiumHome},
    })
  if (installed !== pin.driver.version) {
    out(
      `Installing the ${driver} in ${appiumHome}${installed === undefined ? '' : `, in place of ${installed}`}\n`,
    )
    // Appium installs no driver over one its APPIUM_HOME already registers, so the other version goes first.
    if (installed !== undefined) {
      const removal = await appium(['driver', 'uninstall', pin.driver.name])
      if (removal.timedOut) {
        fail([
          `appium did not finish within ${duration(npmSeconds)} removing the ${pin.driver.name} driver ${installed}, so thumbjar stopped it.`,
        ])
        return 1
      }
      if (driverVersion() !== undefined) {
        fail([
          `appium exited with ${removal.status}, and ${appiumHome} still has the ${pin.driver.name} driver ${installed}. Its output above says why.`,
        ])
        return 1
      }
    }
    const result = await appium([
      'driver',
      'install',
      `${pin.driver.name}@${pin.driver.version}`,
    ])
    if (result.timedOut) {
      fail([
        `appium did not finish within ${duration(npmSeconds)} installing the ${driver}, so thumbjar stopped it.`,
      ])
      return 1
    }
    if (driverVersion() !== pin.driver.version) {
      fail([
        `appium exited with ${result.status}, and ${appiumHome} still has no ${driver}. Its output above says why.`,
      ])
      return 1
    }
  }
  ok(`appium driver ${pin.driver.name} ${pin.driver.version}`)

  try {
    const {version, arch, directory} = await wdaTarget(execute)
    const label = `WebDriverAgent ${version} (${arch})`
    const cache = dirname(directory)
    if (existsSync(cache)) {
      for (const entry of readdirSync(cache)) {
        if (entry.startsWith('.download-')) {
          rmSync(join(cache, entry), {recursive: true, force: true})
        }
      }
    }
    if (
      await validatedRunner(execute, directory, arch).catch(() => undefined)
    ) {
      ok(`${label} already prepared`)
      return 0
    }
    const nodeArch = dependencies.nodeArch ?? process.arch
    const nodeAs =
      nodeArch === 'arm64' ? 'arm64' : nodeArch === 'x64' ? 'x86_64' : nodeArch
    if (nodeAs !== arch) {
      throw new Error(
        `Node runs as ${nodeAs} on an ${arch} Mac, and Appium would download the ${nodeAs} WebDriverAgent. Install a native ${arch} Node`,
      )
    }
    out(`Downloading ${label}\n`)
    mkdirSync(cache, {recursive: true})
    const staging = join(cache, `.download-${randomUUID()}`)
    try {
      const result = await appium([
        'driver',
        'run',
        pin.driver.name,
        'download-wda',
        '--',
        '--platform=ios',
        '--kind=sim',
        `--outdir=${staging}`,
      ])
      if (result.timedOut) {
        throw new Error(
          `download-wda did not finish within ${duration(npmSeconds)}`,
        )
      }
      if (result.status !== 0) {
        throw new Error(
          `download-wda exited with ${result.status}; see its output above`,
        )
      }
      await validatedRunner(execute, staging, arch)
      rmSync(directory, {recursive: true, force: true})
      renameSync(staging, directory)
    } finally {
      rmSync(staging, {recursive: true, force: true})
    }
    ok(label)
  } catch (error) {
    fail([
      `Could not prepare WebDriverAgent: ${error instanceof Error ? error.message : String(error)}.`,
      'Fix the problem and rerun thumbjar setup ios.',
    ])
    return 1
  }
  return 0
}

/** The developer directory `xcode-select -p` names, or `undefined` when there is none to name. */
async function developerDirectory(): Promise<string | undefined> {
  const tool = onPath('xcode-select')
  if (tool === undefined) {
    return undefined
  }
  const result = await execute(tool, ['-p'], {
    group: false,
    seconds: XCODE_SELECT_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
  })
  const path = result.stdout.trim()
  return result.status === 0 && path !== '' ? path : undefined
}

/** Whether `version` is a later iOS version than `than`, by its numbers: `26.1` is later than `9.3`. */
function newer(version: string, than: string): boolean {
  const left = version.split('.').map(Number)
  const right = than.split('.').map(Number)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const one = left[index] ?? 0
    const other = right[index] ?? 0
    if (one !== other) {
      return one > other
    }
  }
  return false
}

/**
 * The iPhone to create the simulator on: the newest plain model, such as `iPhone 16`, whose screen and keyboard are
 * the ones most people type on. The order `simctl` lists device types in differs between Xcode versions, so the newest
 * is the one with the highest number in its name. When the runtime has no plain model, a Pro or an SE comes before a
 * Pro Max, Plus or mini, whose keyboards differ most from the plain model's.
 */
function pickIphone(types: DeviceType[]): DeviceType | undefined {
  const rank = (name: string) =>
    /^iPhone \d+$/.test(name)
      ? 0
      : /\b(?:Pro Max|Plus|mini)$/.test(name)
        ? 2
        : 1
  const number = (name: string) => Number(/^iPhone (\d+)/.exec(name)?.[1] ?? 0)
  const better = (type: DeviceType, best: DeviceType) =>
    rank(type.name) < rank(best.name) ||
    (rank(type.name) === rank(best.name) &&
      number(type.name) > number(best.name))
  return types
    .filter((type) => type.productFamily === 'iPhone')
    .reduce<DeviceType | undefined>(
      (best, type) => (best === undefined || better(type, best) ? type : best),
      undefined,
    )
}

/**
 * Rank the identifiers `simulatorForm` calls a tablet (`iPad-Pro-11-inch…`): by the number after `-M` first, then by
 * a `-<n>th-generation` number where there is one (a type with neither ranks lowest).
 * Within a generation the lexically smallest identifier wins, independent of simctl order and memory size.
 */
function pickTablet(types: DeviceType[]): DeviceType | undefined {
  const rank = (type: DeviceType) => {
    const chip = /-M(\d+)(?:-|$)/.exec(type.identifier)
    const older = /-(\d+)(?:st|nd|rd|th)-generation/.exec(type.identifier)
    return {
      type,
      chip: Number(chip?.[1] ?? 0),
      generation: Number(older?.[1] ?? 1),
    }
  }
  return types
    .filter((type) => simulatorForm(type.identifier) === 'tablet')
    .map(rank)
    .sort(
      (left, right) =>
        right.chip - left.chip ||
        right.generation - left.generation ||
        left.type.identifier.localeCompare(right.type.identifier, 'en'),
    )[0]?.type
}

/** Why a named simulator cannot be used for the requested form. */
function unusableSimulator(
  device: Device,
  runtime: Runtime,
  form: IosForm,
): string | undefined {
  if (device.isAvailable === false) {
    return `cannot run: ${device.availabilityError ?? 'xcrun simctl lists it as unavailable'}`
  }
  if (runtime.platform !== undefined && runtime.platform !== 'iOS') {
    return `runs ${runtime.platform} ${runtime.version}, and thumbjar types on iOS`
  }
  if (simulatorForm(device.deviceTypeIdentifier ?? '') === form) {
    return undefined
  }
  if (form === 'tablet') {
    return 'is not an iPad Pro 11-inch'
  }
  const family = runtime.supportedDeviceTypes?.find(
    (type) => type.identifier === device.deviceTypeIdentifier,
  )?.productFamily
  if (family !== undefined && family !== 'iPhone') {
    const article = /^[AEIOUaeiou]/.test(family) ? 'an' : 'a'
    return `is ${article} ${family}, and thumbjar types on an iPhone`
  }
  return 'is not an iPhone'
}

/** `webdriverio` as the project in the working directory resolves it, which is where thumbjar's driver loads it. */
function projectWebdriverio(): string {
  return createRequire(join(process.cwd(), 'package.json')).resolve(
    'webdriverio',
  )
}
