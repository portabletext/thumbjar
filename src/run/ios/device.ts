// The simulator `thumbjar run` types on: which one, and getting it up with the project's keyboards enabled and its
// key clicks off.
//
// Both go into the device's own preference plists while it is shut down, the way the Appium project's
// `configureLocalization` does, because the running preferences daemon flushes its copy over the file at shutdown
// and would undo a write made while it ran. So a device that does not already hold them is shut down, written and
// booted; one that does is left as it is and only booted when it is not already up.

import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {
  COMMAND_KILL_SECONDS,
  SIMCTL_SECONDS,
  SIMULATOR_BOOT_SECONDS,
} from '../../device/budget.ts'
import {
  simulatorForm,
  simulatorName,
  unsupportedKeyboard,
  type IosForm,
} from '../../ios/form.ts'
import type {execute} from '../../process.ts'
import {DeviceError, type Device} from '../backend.ts'
import {
  keyboardsChanged,
  keyboardsFor,
  lastUsedForLanguage,
} from './keyboards.ts'
import {
  plistStrings,
  readPlistBoolean,
  readPlistKey,
  simulatorDeviceType,
  writePlistKey,
} from './plist.ts'
import {
  chooseSimulator,
  listSimulators,
  simulatorPreferences,
  simulatorDirectory,
  XCRUN,
  type Simulator,
} from './simctl.ts'

type Run = typeof execute

/** `com.apple.preferences.sounds`, the domain holding the keyboard's click sound, and the key that turns it off. */
const SOUNDS = 'com.apple.preferences.sounds.plist'
const KEYBOARD_AUDIO = 'keyboard-audio'

export type SimulatorDependencies = {
  /** The simulator this run uses, instead of `THUMBJAR_IOS_UDID`. */
  udid?: string | undefined
  /** The directory holding the simulators' data, `~/Library/Developer/CoreSimulator/Devices` unless given. */
  devices?: string
  /** How long a boot and its `bootstatus` get. */
  bootSeconds?: number
}

/**
 * Chooses the simulator and, with `boot`, makes `start` get it ready: the one `THUMBJAR_IOS_UDID` names, booted or
 * not, else the named simulator for the requested form. Only a simulator this run booted is ever shut down.
 *
 * Without `boot` it chooses nothing: with a `THUMBJAR_IOS_UDID` it checks that simulator's form and keyboard, and
 * without one there is nothing to check, so the tests use the `THUMBJAR_IOS_UDID` the caller set, as a plain
 * `vitest run` on a simulator prepared earlier does.
 */
export async function chooseDevice(
  run: Run,
  options: {
    boot: boolean
    signal: AbortSignal
    keyboard: string
    form?: IosForm
  },
  dependencies: SimulatorDependencies = {},
): Promise<Device> {
  const udid = dependencies.udid ?? process.env.THUMBJAR_IOS_UDID
  const kept: Device = {
    notes: [],
    boots: false,
    reused: false,
    start: () => Promise.resolve({}),
    close: () => Promise.resolve(undefined),
  }
  const form = options.form ?? 'phone'
  const check = async (selected: string, origin: 'udid' | 'named') => {
    const read = await simulatorDeviceType(
      run,
      join(simulatorDirectory(selected, dependencies.devices), 'device.plist'),
      {signal: options.signal},
    )
    if ('reason' in read) {
      return read.reason
    }
    const actual = simulatorForm(read.identifier)
    // Only a simulator carrying thumbjar's own name is offered for deletion, never one a UDID picked.
    const name = simulatorName(form)
    const setup = `thumbjar setup ios${form === 'tablet' ? ' --tablet' : ''}`
    if (!actual) {
      return origin === 'udid'
        ? `Unsupported device type ${read.identifier}. thumbjar types on iPhone and iPad Pro 11-inch simulators. Set THUMBJAR_IOS_UDID to an iPhone or iPad Pro 11-inch simulator, or unset it to use the thumbjar simulator (\`thumbjar setup ios\`) or thumbjar-tablet (\`thumbjar setup ios --tablet\`).`
        : `The ${name} simulator ${selected} is ${read.identifier}, which thumbjar does not type on. Delete it with \`xcrun simctl delete ${selected}\` and run \`${setup}\`.`
    }
    if (actual !== form) {
      return origin === 'udid'
        ? `Requested form ${form}, but ${selected} is a ${actual} (${read.identifier}). Run with --form ${actual}, or set THUMBJAR_IOS_UDID to a ${form} simulator (or unset it to use the ${name} simulator).`
        : `The ${name} simulator ${selected} is a ${actual} (${read.identifier}), not a ${form}. Run with --form ${actual}, or delete it with \`xcrun simctl delete ${selected}\` and run \`${setup}\` to create a ${form}.`
    }
    return unsupportedKeyboard(actual, options.keyboard)
  }
  if (!options.boot) {
    const error = udid ? await check(udid, 'udid') : undefined
    return error ? {...kept, error} : kept
  }
  let simulators: Simulator[]
  try {
    simulators = await listSimulators(run, options.signal)
  } catch (error) {
    return {
      ...kept,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  const chosen = chooseSimulator(simulators, udid, form)
  if ('error' in chosen) {
    return {...kept, error: chosen.error}
  }
  const {simulator, note} = chosen
  const error = await check(simulator.udid, udid ? 'udid' : 'named')
  if (error) {
    return {...kept, error}
  }
  const keyboards = keyboardsFor(options.keyboard)
  const prefs = simulatorPreferences(simulator.udid, dependencies.devices)
  const global = join(prefs, '.GlobalPreferences.plist')
  // A booted device whose keyboards are already settled and which is already silent is reused: shutting it down
  // to write what is already there would cost a boot and lose whatever else is running on it. Settled is the same
  // test the run makes after a boot, so a device where iOS turned multilingual typing on or added a keyboard is
  // rewritten rather than reused into a run that would fail on it. A device seeded before thumbjar turned the
  // clicks off reads back no `keyboard-audio` and goes through the writes again. The flag is a scalar, so it is read
  // with `readPlistBoolean`: the JSON read refuses a scalar root, which kept this check false on every device.
  const seeded =
    simulator.state === 'Booted' &&
    keyboardsChanged(
      plistStrings(
        await readPlistKey(run, {
          plist: global,
          key: 'AppleKeyboards',
          signal: options.signal,
        }),
      ),
      keyboards,
    ) === undefined &&
    (await readPlistBoolean(run, {
      plist: join(prefs, SOUNDS),
      key: KEYBOARD_AUDIO,
      signal: options.signal,
    })) === false
  const env = {
    THUMBJAR_IOS_UDID: simulator.udid,
    THUMBJAR_IOS_VERSION: simulator.version,
  }
  if (seeded) {
    return {
      ...kept,
      notes: [note, `device: reusing the booted simulator ${simulator.udid}`],
      reused: true,
      start: () => Promise.resolve({env}),
    }
  }
  // Set before the boot call, so a boot that never answered, because the run was stopped in it, still counts as
  // this run's: simctl boots the device before it returns, so the attempt alone is what ownership rests on.
  let attempted = false
  // Both the boot and its `bootstatus` answered, so the simulator is known to be up and the close needs no read.
  let booted = false
  const bootSeconds = dependencies.bootSeconds ?? SIMULATOR_BOOT_SECONDS
  const simctl = (
    args: string[],
    signal: AbortSignal,
    seconds = SIMCTL_SECONDS,
  ) =>
    run(XCRUN, ['simctl', ...args], {
      seconds,
      killAfter: COMMAND_KILL_SECONDS,
      signal,
    })
  return {
    notes: [note],
    boots: true,
    reused: false,
    start: async (_out, signal, log) => {
      if (simulator.state === 'Booted') {
        log(
          `device: shutting the simulator ${simulator.udid} down to set up its keyboards and silence its keys`,
        )
        const shutdown = await simctl(['shutdown', simulator.udid], signal)
        if (shutdown.status !== 0) {
          throw new DeviceError(
            `\`xcrun simctl shutdown ${simulator.udid}\` exited with status ${shutdown.status}${
              shutdown.stderr.trim() ? `: ${shutdown.stderr.trim()}` : ''
            }`,
          )
        }
      }
      const failure = await seedPreferences(run, {
        prefs,
        keyboards,
        keyboard: options.keyboard,
        signal,
      })
      if (failure !== undefined) {
        throw new DeviceError(
          `the simulator's keyboard preferences could not be written: ${failure}`,
        )
      }
      const started = Date.now()
      log(`device: booting the simulator ${simulator.udid}`)
      attempted = true
      const boot = await simctl(['boot', simulator.udid], signal, bootSeconds)
      if (boot.status !== 0) {
        throw new DeviceError(
          boot.timedOut === true
            ? `the simulator ${simulator.udid} had not booted after ${bootSeconds}s`
            : `\`xcrun simctl boot ${simulator.udid}\` exited with status ${boot.status}${
                boot.stderr.trim() ? `: ${boot.stderr.trim()}` : ''
              }`,
        )
      }
      log(`device: waiting for ${simulator.udid} to finish booting`)
      const status = await simctl(
        ['bootstatus', simulator.udid, '-b'],
        signal,
        bootSeconds,
      )
      if (status.status !== 0) {
        throw new DeviceError(
          status.timedOut === true
            ? `the simulator ${simulator.udid} had not finished booting after ${bootSeconds}s: \`simctl bootstatus -b\` never returned`
            : `\`xcrun simctl bootstatus ${simulator.udid} -b\` exited with status ${status.status}${
                status.stderr.trim() ? `: ${status.stderr.trim()}` : ''
              }`,
        )
      }
      booted = true
      log(
        `device: ${simulator.udid} booted in ${Math.round((Date.now() - started) / 1000)}s`,
      )
      return {env, booted: Math.floor(Date.now() / 1000)}
    },
    // Runs after a start that threw and after one the run's stop cut short, so it answers for every boot this run
    // began. A boot that did not finish leaves the simulator in a state only simctl knows, so that state is read
    // back rather than guessed; a boot that did finish is already known to be up and is shut down at once.
    close: async () => {
      if (!attempted) {
        return undefined
      }
      const name = `the simulator ${simulator.udid}`
      // Its own bound: the run's signal has already been spent by a stop, and the close still has to finish.
      const bound = () =>
        AbortSignal.timeout((SIMCTL_SECONDS + COMMAND_KILL_SECONDS) * 1000)
      if (!booted && !(await stillBooted(run, simulator.udid, bound()))) {
        return {closed: true, line: `device: ${name} never came up`}
      }
      const shutdown = await simctl(['shutdown', simulator.udid], bound())
      if (shutdown.status === 0) {
        return {closed: true, line: `device: closed ${name}`}
      }
      // simctl refuses to shut down a simulator that is already down, as one it lost after the boot is. That is
      // the close done, not a simulator left running.
      if (!(await stillBooted(run, simulator.udid, bound()))) {
        return {closed: true, line: `device: ${name} was already shut down`}
      }
      return {
        closed: false,
        line: `DEVICE NOT CLOSED: \`xcrun simctl shutdown ${simulator.udid}\` exited with status ${shutdown.status}. Shut it down yourself with \`xcrun simctl shutdown ${simulator.udid}\`.`,
      }
    },
  }
}

/**
 * Whether simctl still lists `udid` as booted, for a close that has to tell a simulator its own boot left running
 * from one that never came up. A simctl that does not answer counts as booted, so the close tries the shutdown
 * rather than walk away from a simulator that may well be up.
 */
async function stillBooted(
  run: Run,
  udid: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    return (await listSimulators(run, signal)).some(
      (each) => each.udid === udid && each.state === 'Booted',
    )
  } catch {
    return true
  }
}

/**
 * Writes `keyboards` into the shut-down device's `.GlobalPreferences.plist` and `com.apple.Preferences.plist`, and
 * for Japanese the device language and locale too, so it comes up with the keyboards enabled and on the first of
 * them, and turns the keyboard's click sound off. Answers the first write that failed, or `undefined` once all of
 * them went through.
 */
async function seedPreferences(
  run: Run,
  options: {
    prefs: string
    keyboards: string[]
    keyboard: string
    signal: AbortSignal
  },
): Promise<string | undefined> {
  const {prefs, keyboards, keyboard, signal} = options
  if (!existsSync(prefs)) {
    return `${prefs} is not there, so this is not a simulator thumbjar can set up`
  }
  const global = join(prefs, '.GlobalPreferences.plist')
  const preferences = join(prefs, 'com.apple.Preferences.plist')
  const enabled = JSON.stringify(keyboards)
  const writes: {plist: string; key: string; value: string[]}[] = [
    {plist: global, key: 'AppleKeyboards', value: ['-json', enabled]},
    {plist: global, key: 'AppleKeyboardsExpanded', value: ['-integer', '1']},
    ...(keyboard === 'ja-JP'
      ? [
          {
            plist: global,
            key: 'AppleLanguages',
            value: ['-json', '["ja","en"]'],
          },
          {plist: global, key: 'AppleLocale', value: ['-string', 'ja_JP']},
        ]
      : []),
    // The keyboard picker's own copy: without it the device comes up with the keyboards enabled but on another one.
    {
      plist: preferences,
      key: 'KeyboardsCurrentAndNext',
      value: ['-json', enabled],
    },
    {
      plist: preferences,
      key: 'KeyboardLastUsed',
      value: ['-string', keyboards[0]!],
    },
    {
      plist: preferences,
      key: 'KeyboardLastUsedForLanguage',
      value: ['-json', JSON.stringify(lastUsedForLanguage(keyboards))],
    },
    // The click a key makes. `simctl erase` deletes this plist, so every run writes it rather than setup once.
    {
      plist: join(prefs, SOUNDS),
      key: KEYBOARD_AUDIO,
      value: ['-bool', 'false'],
    },
  ]
  for (const write of writes) {
    const failure = await writePlistKey(run, {...write, signal})
    if (failure !== undefined) {
      return failure
    }
  }
  return undefined
}
