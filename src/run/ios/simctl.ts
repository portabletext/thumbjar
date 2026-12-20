// What `xcrun simctl` tells `thumbjar run` about the simulators on this Mac, and the calls it makes on one.

import {homedir} from 'node:os'
import {join} from 'node:path'
import {
  COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
} from '../../device/budget.ts'
import {simulatorName, type IosForm} from '../../ios/form.ts'
import type {execute} from '../../process.ts'

export const XCRUN = '/usr/bin/xcrun'

/**
 * The directory CoreSimulator keeps `udid`'s own files in, its `device.plist` among them. `devices` is where it keeps
 * every simulator's, which only a test replaces.
 */
export function simulatorDirectory(udid: string, devices?: string): string {
  return join(
    devices ?? join(homedir(), 'Library/Developer/CoreSimulator/Devices'),
    udid,
  )
}

/** The directory holding `udid`'s preference plists, the ones the keyboards go into while the device is shut down. */
export function simulatorPreferences(udid: string, devices?: string): string {
  return join(simulatorDirectory(udid, devices), 'data/Library/Preferences')
}

/** One simulator of `simctl list devices -j`, with the runtime it belongs to. */
export type Simulator = {
  udid: string
  name: string
  /** `Booted`, `Shutdown`, or any other state simctl reports. */
  state: string
  /** The runtime identifier, `com.apple.CoreSimulator.SimRuntime.iOS-26-2`. */
  runtime: string
  /** The iOS version of that runtime, `26.2`, which the tests pass Appium as `appium:platformVersion`. */
  version: string
}

type Run = typeof execute

/**
 * Every simulator `xcrun simctl list devices -j` lists, iOS runtimes only, newest runtime first. Rejects with the
 * message to fail the run with when simctl does not answer with devices.
 */
export async function listSimulators(
  run: Run,
  signal: AbortSignal,
): Promise<Simulator[]> {
  const listed = await run(XCRUN, ['simctl', 'list', 'devices', '-j'], {
    seconds: COMMAND_READ_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    signal,
  })
  if (listed.status !== 0) {
    throw new Error(
      `\`xcrun simctl list devices -j\` exited with status ${listed.status}${
        listed.stderr.trim() ? `: ${listed.stderr.trim()}` : ''
      }`,
    )
  }
  let devices: unknown
  try {
    devices = (JSON.parse(listed.stdout) as {devices?: unknown}).devices
  } catch (error) {
    throw new Error(
      `\`xcrun simctl list devices -j\` did not answer JSON: ${String(error)}`,
    )
  }
  if (typeof devices !== 'object' || devices === null) {
    throw new Error('`xcrun simctl list devices -j` listed no devices')
  }
  const simulators: Simulator[] = []
  for (const [runtime, listed] of Object.entries(
    devices as Record<string, unknown>,
  )) {
    const version = iosVersion(runtime)
    if (version === undefined || !Array.isArray(listed)) {
      continue
    }
    for (const device of listed as Record<string, unknown>[]) {
      if (
        typeof device.udid === 'string' &&
        typeof device.name === 'string' &&
        typeof device.state === 'string'
      ) {
        simulators.push({
          udid: device.udid,
          name: device.name,
          state: device.state,
          runtime,
          version,
        })
      }
    }
  }
  return simulators.sort((a, b) => compareVersions(b.version, a.version))
}

/**
 * The iOS version of a runtime identifier, `26.2` for `com.apple.CoreSimulator.SimRuntime.iOS-26-2`, or `undefined`
 * for a runtime of another platform, such as watchOS, whose devices thumbjar never runs on.
 */
export function iosVersion(runtime: string): string | undefined {
  const found = /\.SimRuntime\.iOS-([\d-]+)$/.exec(runtime)
  return found === null ? undefined : found[1]!.replaceAll('-', '.')
}

/** The build of `runtime` in what `xcrun simctl list runtimes -j` answered, `23C54`, or `undefined` when it lists none. */
export function runtimeBuild(
  listed: string,
  runtime: string,
): string | undefined {
  const found = listedEntries(listed, 'runtimes').find(
    (each) => each.identifier === runtime,
  )?.buildversion
  return typeof found === 'string' && found !== '' ? found : undefined
}

/**
 * The name of the device type `identifier` in what `xcrun simctl list devicetypes -j` answered, `iPhone 17 Pro`, or
 * `undefined` when it lists none.
 */
export function deviceTypeName(
  listed: string,
  identifier: string,
): string | undefined {
  const found = listedEntries(listed, 'devicetypes').find(
    (each) => each.identifier === identifier,
  )?.name
  return typeof found === 'string' && found !== '' ? found : undefined
}

function listedEntries(
  listed: string,
  key: 'runtimes' | 'devicetypes',
): Record<string, unknown>[] {
  try {
    const entries = (JSON.parse(listed) as Record<string, unknown>)[key]
    return Array.isArray(entries)
      ? entries.filter(
          (each): each is Record<string, unknown> =>
            typeof each === 'object' && each !== null,
        )
      : []
  } catch {
    return []
  }
}

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let part = 0; part < Math.max(left.length, right.length); part++) {
    const difference = (left[part] ?? 0) - (right[part] ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return 0
}

/**
 * The simulator to run on: the one `THUMBJAR_IOS_UDID` names, which must exist, booted or not; else the newest
 * runtime's simulator named for the requested form. Answers the reason to fail the run with when there is neither.
 */
export function chooseSimulator(
  simulators: Simulator[],
  udid: string | undefined,
  form: IosForm = 'phone',
): {simulator: Simulator; note: string} | {error: string} {
  const name = simulatorName(form)
  if (udid) {
    const simulator = simulators.find((each) => each.udid === udid)
    return simulator === undefined
      ? {
          error: `THUMBJAR_IOS_UDID is ${udid}, but \`xcrun simctl list devices\` does not list a simulator with that UDID. Check it with \`xcrun simctl list devices\`, or unset THUMBJAR_IOS_UDID to use the ${name} simulator.`,
        }
      : {
          simulator,
          note: `device: ${simulator.name} ${udid} on iOS ${simulator.version}, from THUMBJAR_IOS_UDID`,
        }
  }
  const named = simulators.filter((each) => each.name === name)
  const [first] = named
  if (first === undefined) {
    return {
      error: `no simulator named ${name} and no THUMBJAR_IOS_UDID, so thumbjar has no simulator to run on. Create it with \`thumbjar setup ios${form === 'tablet' ? ' --tablet' : ''}\`, or set THUMBJAR_IOS_UDID to a simulator of your own from \`xcrun simctl list devices\`.`,
    }
  }
  return {
    simulator: first,
    note:
      named.length > 1
        ? `device: ${named.length} simulators are named ${name} (${named.map((each) => `${each.udid} on iOS ${each.version}`).join(', ')}), using the newest runtime's, ${first.udid}`
        : `device: the ${name} simulator ${first.udid} on iOS ${first.version}`,
  }
}
