import {spawn, type ChildProcess} from 'node:child_process'
import {closeSync, openSync, readFileSync, statSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {bootCompleted} from '../device/boot.ts'
import {
  BOOT_POLL_SECONDS,
  COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
  EMULATOR_BOOT_SECONDS,
  EMULATOR_SIGNAL_EXIT_SECONDS,
} from '../device/budget.ts'
import {Deadline, execute, killGroup, within} from '../process.ts'
import {AVD, avdHome} from '../setup/android.ts'
import {androidTool} from './sdk.ts'

/** The device `thumbjar run` runs on, chosen by `chooseDevice`. */
export type Device = {
  /** Lines for `phases.log` about the choice. */
  notes: string[]
  /** Why there is no device to run on, before anything was booted. */
  error?: string
  /** The `adb` the device was chosen with, which the run's stages call too, or none for the one on PATH. */
  adb?: string
  /** Whether `start` boots the AVD, so the device's boot time is known only after it. */
  boots: boolean
  /**
   * Whether the device is a `thumbjar` emulator that was already running, which an earlier run may have prepared
   * long ago, so its boot's log lines may be gone.
   */
  reused: boolean
  /**
   * Boots the AVD when `boots`, writing its output to `emulator.log` in `out`, and resolves once Android finished
   * booting with the serial to give adb and when the emulator came online, in epoch seconds. Rejects with a
   * `DeviceError` when it cannot. Without `boots` it resolves at once with the serial chosen, or none for adb's own
   * default device.
   */
  start: (
    out: string,
    signal: AbortSignal,
    note: (line: string) => void,
  ) => Promise<{serial: string | undefined; booted?: number}>
  /**
   * Closes the emulator `start` booted, if any, and resolves once its process group is gone, with the line to log.
   * `closed` is `false` only when a process this run spawned is still running. A device this run did not boot is
   * never touched.
   */
  close: () => Promise<{closed: boolean; line: string} | undefined>
}

export class DeviceError extends Error {}

type Dependencies = {
  platform?: NodeJS.Platform
  arch?: string
  /** Signals the process group of the emulator this run spawned. */
  kill?: (pid: number, signal: NodeJS.Signals) => void
  seconds?: {
    boot?: number
    poll?: number
    signalExit?: number
  }
}

/**
 * Chooses the device with the Android SDK's `adb` and `emulator`, else those on PATH, in this order: the one
 * `ANDROID_SERIAL` names, which adb must list online; else the first running emulator of the `thumbjar` AVD; else the
 * `thumbjar` AVD, booted by `start`. Other devices are ignored, and
 * only an emulator this run booted is ever closed. Without `boot` it chooses nothing and adb uses its default device.
 */
export async function chooseDevice(
  options: {boot: boolean; signal: AbortSignal},
  dependencies: Dependencies = {},
): Promise<Device> {
  const seconds = {
    boot: EMULATOR_BOOT_SECONDS,
    poll: BOOT_POLL_SECONDS,
    signalExit: EMULATOR_SIGNAL_EXIT_SECONDS,
    ...dependencies.seconds,
  }
  const kept = (
    serial: string | undefined,
    notes: string[],
    adb?: string,
    reused = false,
  ): Device => ({
    notes,
    ...(adb === undefined ? {} : {adb}),
    boots: false,
    reused,
    start: () => Promise.resolve({serial}),
    close: () => Promise.resolve(undefined),
  })
  if (!options.boot) {
    return kept(undefined, [])
  }
  const platform = dependencies.platform ?? process.platform
  const adbTool = androidTool('adb', platform)
  if (adbTool.path === undefined) {
    return {
      ...kept(undefined, []),
      error: `\`adb\` is neither in the Android SDK, at ${adbTool.inSdk}, nor on PATH, so thumbjar cannot find or boot a device. Install it with \`sdkmanager platform-tools\`, or set ANDROID_HOME to the Android SDK that has it.`,
    }
  }
  const adb = adbTool.path
  const given = process.env.ANDROID_SERIAL
  const listed = await devices(adb, options.signal)
  if (given) {
    const state = listed.find((device) => device.serial === given)?.state
    if (state !== 'device') {
      return {
        ...kept(given, [], adb),
        error: `ANDROID_SERIAL is ${given}, but \`adb devices\` ${state === undefined ? 'does not list it' : `lists it as ${state}, not device`}. Check the serial with \`adb devices\`, or unset ANDROID_SERIAL to use or boot the ${AVD} emulator.`,
      }
    }
    return kept(given, [`device: ${given}, from ANDROID_SERIAL`], adb)
  }
  const running: string[] = []
  for (const {serial} of listed) {
    if (
      serial.startsWith('emulator-') &&
      (await avdName(adb, serial, options.signal)) === AVD
    ) {
      running.push(serial)
    }
  }
  const [first] = running
  if (first !== undefined) {
    return kept(
      first,
      [
        running.length > 1
          ? `device: ${running.length} ${AVD} emulators are running (${running.join(', ')}), reusing the first, ${first}`
          : `device: reusing the running ${AVD} emulator ${first}`,
      ],
      adb,
      true,
    )
  }
  let child: ChildProcess | undefined
  let exit: Promise<void> | undefined
  let exited = false
  let serial: string | undefined
  const kill = dependencies.kill ?? killGroup
  return {
    notes: [],
    adb,
    boots: true,
    reused: false,
    start: async (out, signal, note) => {
      const emulator = androidTool('emulator', platform)
      const command = emulator.path
      if (command === undefined) {
        throw new DeviceError(
          `no device is running and \`emulator\` is neither in the Android SDK, at ${emulator.inSdk}, nor on PATH, so thumbjar cannot boot the ${AVD} AVD. Install the emulator with \`sdkmanager emulator\`, set ANDROID_HOME to the Android SDK that has it, or start a device yourself and set ANDROID_SERIAL.`,
        )
      }
      // The directory `thumbjar setup android` created the AVD in, given to every emulator call so it looks nowhere else. The
      // emulator passes over an ANDROID_AVD_HOME that is not an existing directory for folders of its own, which may
      // hold another thumbjar AVD, so the run boots nothing then.
      const home = avdHome()
      if (!statSync(home, {throwIfNoEntry: false})?.isDirectory()) {
        throw new DeviceError(
          `no device is running and there is no ${AVD} AVD to boot: ${home}, the folder thumbjar setup android creates it in, is not a directory. Create it with \`thumbjar setup android\`, or start a device yourself and set ANDROID_SERIAL.`,
        )
      }
      const env = {...process.env, ANDROID_AVD_HOME: home}
      const avds = await execute(command, ['-list-avds'], {
        env,
        seconds: COMMAND_READ_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal,
      })
      if (avds.status !== 0) {
        throw new DeviceError(
          `no device is running and \`${command} -list-avds\` exited with status ${avds.status}, so thumbjar cannot boot the ${AVD} AVD: ${avds.stderr.trim()}`,
        )
      }
      if (!avds.stdout.split(/\r?\n/).some((line) => line.trim() === AVD)) {
        throw new DeviceError(
          `no device is running and there is no ${AVD} AVD to boot: \`emulator -list-avds\` does not list it in ${home}. Create it with \`thumbjar setup android\`, or start a device yourself and set ANDROID_SERIAL.`,
        )
      }
      // The emulator on console port n is emulator-n on adb, so passing a free port names the one this run owns.
      const taken = new Set(
        (await devices(adb, signal)).map((device) => device.serial),
      )
      const port = CONSOLE_PORTS.find((port) => !taken.has(`emulator-${port}`))
      if (port === undefined) {
        throw new DeviceError(
          `no device is running that thumbjar can use, and every emulator console port from ${CONSOLE_PORTS[0]} to ${CONSOLE_PORTS.at(-1)} is in use, so it cannot boot the ${AVD} AVD. Close an emulator, or set ANDROID_SERIAL to one of them.`,
        )
      }
      serial = `emulator-${port}`
      const log = join(out, 'emulator.log')
      note(`device: booting the ${AVD} emulator, its output in ${log}`)
      // Appended to, so a retry's boot keeps the first boot's output in the one log.
      const descriptor = openSync(log, 'a')
      try {
        // Its own process group, so a Ctrl-C at the terminal reaches thumbjar, which closes it, and the close signals
        // the emulator's own children too. libuv resets every signal to its default action in the child, so the
        // emulator never inherits a SIGINT or SIGTERM that thumbjar's own parent ignored.
        child = spawn(command, emulatorArgs(port, dependencies), {
          env,
          detached: true,
          stdio: ['ignore', descriptor, descriptor],
        })
      } finally {
        closeSync(descriptor)
      }
      child.unref()
      const started = child
      exit = new Promise((resolve) => {
        started.once('error', () => {
          exited = true
          resolve()
        })
        started.once('exit', () => {
          exited = true
          resolve()
        })
      })
      const stopped = new AbortController()
      void exit.then(() => stopped.abort())
      const bootStart = Date.now()
      let booted: number | undefined
      // The post-boot command running when the deadline struck, once `sys.boot_completed` printed 1.
      let after: string | undefined
      try {
        await within(
          seconds.boot,
          COMMAND_KILL_SECONDS,
          AbortSignal.any([signal, stopped.signal]),
          async (bounded) => {
            const sleep = () =>
              delay(seconds.poll * 1000, undefined, {signal: bounded})
            while (booted === undefined) {
              for (const device of await devices(adb, bounded)) {
                if (device.serial === serial && device.state === 'device') {
                  booted = epoch()
                }
              }
              if (booted === undefined) {
                await sleep()
              }
            }
            await bootCompleted({
              read: async () =>
                (await read(adb, ['-s', serial!, ...BOOT_COMPLETED], bounded))
                  .stdout,
              waiting: () => {
                note(`device: waiting for ${serial} to finish booting`)
                return Promise.resolve()
              },
              sleep,
            })
            // What thumbjar's CI emulator runner used to do after boot: wake the screen, then turn off the
            // animations, so a transition is never what a step's dump catches. Bounded by the boot's deadline alone,
            // not an adb read's, so a hung adb counts against the boot and the deadline names it.
            for (const args of AFTER_BOOT) {
              after = `adb -s ${serial} ${args.join(' ')}`
              const result = await execute(adb, ['-s', serial!, ...args], {
                killAfter: COMMAND_KILL_SECONDS,
                signal: bounded,
              })
              if (result.status !== 0) {
                throw new DeviceError(
                  `${serial} booted, but \`adb -s ${serial} ${args.join(' ')}\` exited with status ${result.status}, see ${log}`,
                )
              }
            }
          },
        )
      } catch (error) {
        if (error instanceof DeviceError && !signal.aborted) {
          throw error
        }
        if (exited && !signal.aborted) {
          throw new DeviceError(
            `the ${AVD} emulator exited before it finished booting, with status ${started.exitCode ?? started.signalCode}. If another emulator took console port ${port} first, run again. Its last lines in ${log}:\n${tail(log)}`,
          )
        }
        if (error instanceof Deadline && !signal.aborted) {
          throw new DeviceError(
            booted === undefined
              ? `the ${AVD} emulator did not come online on adb as ${serial} within ${seconds.boot}s, see ${log}`
              : after === undefined
                ? `${serial} had not finished booting after ${seconds.boot}s: \`getprop sys.boot_completed\` never printed 1, see ${log}`
                : `${serial} finished booting, but \`${after}\` had not returned when the ${seconds.boot}s boot deadline ran out, see ${log}`,
          )
        }
        throw error
      }
      note(
        `device: ${serial} booted in ${Math.round((Date.now() - bootStart) / 1000)}s`,
      )
      return {serial, booted: booted!}
    },
    close: async () => {
      if (child?.pid === undefined || serial === undefined) {
        return undefined
      }
      const pid = child.pid
      const name = `the ${AVD} emulator ${serial} (pid ${pid})`
      const gone = async (wait: number) => {
        const until = Date.now() + wait * 1000
        while (!(exited && !groupAlive(pid))) {
          if (Date.now() >= until) {
            return false
          }
          await delay(Math.min(100, seconds.poll * 1000))
        }
        return true
      }
      if (exited && !groupAlive(pid)) {
        return {closed: true, line: `device: ${name} has exited`}
      }
      // Only signals to the group this run spawned: its console port may belong to another emulator that took it first,
      // so nothing is ever sent to the serial. The emulator exits cleanly on SIGTERM, and -no-snapshot saves nothing.
      const tried: string[] = []
      for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        // The group of the emulator this run spawned: its leader's pid names it while any of the group runs.
        if (groupAlive(pid)) {
          kill(pid, signal)
        }
        if (await gone(seconds.signalExit)) {
          return {
            closed: true,
            line: `device: closed ${name} with ${signal}${tried.length === 0 ? '' : `, after ${tried.join(' and ')} left it running`}`,
          }
        }
        tried.push(signal)
      }
      return {
        closed: false,
        line: `DEVICE NOT CLOSED: ${name} is still running after ${tried.join(', ')}. Stop it yourself, for example with \`kill -KILL -${pid}\`.`,
      }
    },
  }
}

const BOOT_COMPLETED = ['shell', 'getprop', 'sys.boot_completed']

/** The adb shell commands that make a booted emulator ready, in order, as thumbjar's CI emulator runner used to run them. */
const AFTER_BOOT = [
  ['shell', 'input', 'keyevent', '82'],
  ...[
    'window_animation_scale',
    'transition_animation_scale',
    'animator_duration_scale',
  ].map((name) => ['shell', 'settings', 'put', 'global', name, '0']),
]

/** The even console ports the emulator accepts with `-port`; adb lists the emulator on port n as `emulator-n`. */
const CONSOLE_PORTS = Array.from({length: 65}, (_, index) => 5554 + 2 * index)

function emulatorArgs(port: number, dependencies: Dependencies) {
  const platform = dependencies.platform ?? process.platform
  const arch = dependencies.arch ?? process.arch
  // Linux with no X display, as on a hosted ubuntu runner, which sets no DISPLAY: a window would fail to open there.
  const headless = platform === 'linux' && !process.env.DISPLAY
  // A cold boot each time, so Gboard's Japanese dictionary loads in the boot the prep watches.
  return [
    '-avd',
    AVD,
    '-port',
    String(port),
    '-no-snapshot',
    '-noaudio',
    '-no-boot-anim',
    ...(headless ? ['-no-window'] : []),
    // Apple Silicon's host GPU path, and a headless Linux host's lack of one, need the software renderer, which the
    // emulator runner thumbjar's CI used before gave it too.
    ...((platform === 'darwin' && arch === 'arm64') || headless
      ? ['-gpu', 'swiftshader_indirect']
      : []),
  ]
}

function read(adb: string, args: string[], signal: AbortSignal) {
  return execute(adb, args, {
    seconds: COMMAND_READ_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    signal,
  })
}

/** Every device `adb devices` lists, in any state: a booting emulator is `offline`. */
async function devices(
  adb: string,
  signal: AbortSignal,
): Promise<{serial: string; state: string}[]> {
  const result = await read(adb, ['devices'], signal)
  return result.stdout
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length >= 2)
    .map(([serial, state]) => ({serial: serial!, state: state!}))
}

/** The AVD an emulator runs, from its console, or `undefined` when the console does not say. */
async function avdName(adb: string, serial: string, signal: AbortSignal) {
  const result = await read(adb, ['-s', serial, 'emu', 'avd', 'name'], signal)
  return result.status === 0
    ? result.stdout.split(/\r?\n/)[0]?.trim()
    : undefined
}

function groupAlive(pid: number) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function tail(file: string) {
  try {
    return readFileSync(file, 'utf8')
      .trimEnd()
      .split('\n')
      .slice(-20)
      .join('\n')
  } catch {
    return ''
  }
}

function epoch() {
  return Math.floor(Date.now() / 1000)
}
