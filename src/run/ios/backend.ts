// What `thumbjar run` does on iOS at the points the platforms differ: the simulator, the Simulator.app and the
// Appium server the tests drive Safari through, the device check and the diagnostics. The stages around them,
// which both platforms share, are in ../run.ts.

import {spawn} from 'node:child_process'
import {
  existsSync,
  openSync,
  closeSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {
  COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
  SIMCTL_SECONDS,
  SIMULATOR_APP_POLL_SECONDS,
  SIMULATOR_APP_SECONDS,
} from '../../device/budget.ts'
import type {Backend, StageContext} from '../backend.ts'
import {
  appiumAnswers,
  appiumArgs,
  appiumBinary,
  appiumHome,
  appiumReady,
  APPIUM_URL,
} from './appium.ts'
import {chooseDevice} from './device.ts'
import {keyboardsChanged, keyboardsFor} from './keyboards.ts'
import {
  describePlutilCalls,
  plistStrings,
  readPlistKeyTraced,
  type PlistRead,
} from './plist.ts'
import {retryAfter} from './retry.ts'
import {noSessionOpened} from './session.ts'
import {simulatorPreferences, XCRUN} from './simctl.ts'

/** What the iOS stages wait for, which only their tests shorten. */
export type Waits = {
  /** How long the Simulator.app gets to appear in the process list, and how often that is read. */
  simulatorApp?: number
  simulatorAppPoll?: number
  /** How long an Appium this run started gets to answer `/status`. */
  appium?: number
}

/** The iOS backend. `waits` shortens what the stages wait for, which only their tests do. */
export function iosBackend(waits: Waits = {}): Backend {
  return {
    choose: ({boot, signal, keyboard, execute}) =>
      chooseDevice(execute, {boot, signal, keyboard}),

    prepare: async (context) => {
      const read = await readKeyboards(context)
      const found = plistStrings(read.value)
      const changed = settledKeyboards(context, found)
      writeSimulatorFacts(
        context,
        found,
        changed,
        await traceRead(context, read),
      )
      const fail = async (failure: string) => {
        const line = `PREP FAILED: ${failure}`
        await context.log(line)
        return {status: 1, failure: line, timing: [line]}
      }
      // Before the stages below: a simulator whose keyboards iOS rewrote is one no later stage can put right.
      if (changed !== undefined) {
        return fail(changed)
      }
      for (const stage of [
        noHardwareKeyboard,
        (context: StageContext) => openSimulatorApp(context, waits),
        (context: StageContext) => startAppium(context, waits),
      ]) {
        const failure = await stage(context)
        if (failure !== undefined) {
          return fail(failure)
        }
      }
      return {status: 0}
    },

    check: async (context) => {
      // A simulator simctl still lists as `Booted` is reachable; one it lost, or a simctl that does not answer, is not.
      const listed = await context.execute(
        XCRUN,
        ['simctl', 'list', 'devices', '-j'],
        {
          seconds: SIMCTL_SECONDS,
          killAfter: COMMAND_KILL_SECONDS,
          signal: context.signal,
        },
      )
      const verdict =
        listed.status !== 0
          ? undefined
          : isBooted(listed.stdout, udidOf(context))
            ? 'device'
            : 'lost'
      if (verdict !== undefined) {
        context.timing(`CHECKED ${verdict} at ${epoch()}`)
      }
      return {text: verdict ?? 'unchecked', ok: verdict === 'device'}
    },

    diagnostics: async (context, signal, tests) => {
      const file = join(context.out, 'final.png')
      const shot = await context.execute(
        XCRUN,
        ['simctl', 'io', udidOf(context), 'screenshot', file],
        {seconds: SIMCTL_SECONDS, killAfter: COMMAND_KILL_SECONDS, signal},
      )
      if (shot.status !== 0) {
        await context.log(`diagnostics after the tests rc=${shot.status}`)
      }
      // A test stage whose Appium never opened a session is infrastructure, not a result about the page. Only
      // an Appium this run started has its log here, and a run that reads no log draws no conclusion from it.
      if (
        tests !== 0 &&
        noSessionOpened(
          readJson(join(context.out, 'verdict.json')),
          readText(join(context.out, 'appium.log')),
        )
      ) {
        context.timing('PREP NO_SESSION')
      }
    },

    retryAfter,
  }
}

export const ios = iosBackend()

/** The plist the keyboards are read out of, the one the seeding writes while the device is shut down. */
function globalPreferences(context: StageContext): string {
  return join(simulatorPreferences(udidOf(context)), '.GlobalPreferences.plist')
}

/**
 * The booted simulator's `AppleKeyboards`, as iOS left it, with what each `plutil` call did. The value is
 * `undefined` when plutil could not read it.
 */
async function readKeyboards(context: StageContext): Promise<PlistRead> {
  return await readPlistKeyTraced(context.execute, {
    plist: globalPreferences(context),
    key: 'AppleKeyboards',
    signal: context.signal,
  })
}

/**
 * Why a read of `AppleKeyboards` answered nothing, for `sim.txt`: both plutil calls' status and stderr,
 * and the plist itself as `ls -l` reports it with its size. Scratch tracing for the iOS ladder's rung 3,
 * not for merge: 2 of 16 fresh runners failed prep this way and the cause was never recorded.
 *
 * Only on an unreadable read, and only reads: no retry and no wait. A read that answered says nothing
 * here, so `sim.txt` on a healthy run is the file it already was.
 */
async function traceRead(
  context: StageContext,
  read: PlistRead,
): Promise<string[]> {
  if (plistStrings(read.value) !== undefined) {
    return []
  }
  const plist = globalPreferences(context)
  const listed = await context.execute('/bin/ls', ['-l', plist], {
    seconds: COMMAND_READ_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    signal: context.signal,
  })
  const size = statSafely(plist)
  return [
    ...describePlutilCalls(read.calls).map((line) => `read: ${line}`),
    `read: ls -l exited ${listed.status}: ${
      listed.status === 0
        ? listed.stdout.trim()
        : listed.stderr.trim() || 'and printed nothing'
    }`,
    `read: ${plist} is ${size === undefined ? 'not there' : `${size} bytes`}`,
  ]
}

/** The size of `file` in bytes, or `undefined` when it cannot be read. */
function statSafely(file: string): number | undefined {
  try {
    return statSync(file).size
  } catch {
    return undefined
  }
}

/**
 * Fails the preparation when iOS changed the keyboard list after the boot, before anything types on it, so the
 * run says which keyboards it found rather than failing further on as a result about the page.
 */
function settledKeyboards(
  context: StageContext,
  found: string[] | undefined,
): string | undefined {
  const changed = keyboardsChanged(found, keyboardsFor(context.keyboard))
  return changed === undefined
    ? undefined
    : `${changed} A test typing on those keyboards would not be typing on the ones this run set up.`
}

/** `sim.txt`: which simulator the run is on and which keyboards it came up with, for a reader of the artifacts. */
function writeSimulatorFacts(
  context: StageContext,
  found: string[] | undefined,
  changed: string | undefined,
  trace: string[],
): void {
  const udid = udidOf(context)
  writeFileSync(
    join(context.out, 'sim.txt'),
    [
      `udid ${udid}`,
      `ios ${context.env.THUMBJAR_IOS_VERSION ?? ''}`,
      `keyboard ${context.keyboard}`,
      `wanted ${keyboardsFor(context.keyboard).join(' ')}`,
      `AppleKeyboards after boot: ${found === undefined ? 'unreadable' : found.join(' ')}`,
      `settled ${changed === undefined ? 'yes' : 'no'}`,
      // Scratch tracing for rung 3, not for merge: on an unreadable read only, why it was unreadable.
      ...trace,
      '',
    ].join('\n'),
  )
}

/**
 * Turns the hardware keyboard off for this simulator, which the Simulator.app reads when it attaches below. With it
 * on, a test's keys would go to the Mac's own keyboard and the software keyboard the driver taps never comes up.
 */
async function noHardwareKeyboard(
  context: StageContext,
): Promise<string | undefined> {
  const udid = udidOf(context)
  for (const args of [
    ['ConnectHardwareKeyboard', '-bool', 'false'],
    [
      'DevicePreferences',
      '-dict-add',
      udid,
      '<dict><key>ConnectHardwareKeyboard</key><false/></dict>',
    ],
  ]) {
    const written = await context.execute(
      '/usr/bin/defaults',
      ['write', 'com.apple.iphonesimulator', ...args],
      {
        seconds: SIMCTL_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal: context.signal,
      },
    )
    if (written.status !== 0) {
      return `\`defaults write com.apple.iphonesimulator ${args[0]}\` exited with status ${written.status}${
        written.stderr.trim() ? `: ${written.stderr.trim()}` : ''
      }`
    }
  }
  return undefined
}

/**
 * Opens the Simulator.app of the selected Xcode on the device, and waits until it is running. Appium restarts a
 * booted device unless that exact app, the one `xcode-select -p` names, is already attached to it, which would
 * throw away the keyboards this run just seeded.
 */
async function openSimulatorApp(
  context: StageContext,
  waits: Waits,
): Promise<string | undefined> {
  const developer = await context.execute('/usr/bin/xcode-select', ['-p'], {
    seconds: SIMCTL_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    signal: context.signal,
  })
  if (developer.status !== 0) {
    return `\`xcode-select -p\` exited with status ${developer.status}${
      developer.stderr.trim() ? `: ${developer.stderr.trim()}` : ''
    }`
  }
  const app = join(developer.stdout.trim(), 'Applications/Simulator.app')
  const opened = await context.execute(
    '/usr/bin/open',
    ['-a', app, '--args', '-CurrentDeviceUDID', udidOf(context)],
    {
      seconds: SIMCTL_SECONDS,
      killAfter: COMMAND_KILL_SECONDS,
      signal: context.signal,
    },
  )
  if (opened.status !== 0) {
    return `\`open -a ${app}\` exited with status ${opened.status}${
      opened.stderr.trim() ? `: ${opened.stderr.trim()}` : ''
    }`
  }
  const seconds = waits.simulatorApp ?? SIMULATOR_APP_SECONDS
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    const running = await context.execute('/usr/bin/pgrep', ['-f', app], {
      seconds: SIMCTL_SECONDS,
      killAfter: COMMAND_KILL_SECONDS,
      signal: context.signal,
    })
    if (running.status === 0) {
      await context.log(`device: ${app} is running`, {quiet: true})
      return undefined
    }
    if (Date.now() >= deadline) {
      return `${app} did not start within ${seconds}s`
    }
    await delay(
      (waits.simulatorAppPoll ?? SIMULATOR_APP_POLL_SECONDS) * 1000,
      undefined,
      {signal: context.signal},
    )
  }
}

/**
 * Leaves an Appium XCUITest server listening on 4723: the one that already answers there, as a developer who keeps
 * one running has, else the one `thumbjar setup ios` installed, started with its log in `appium.log` and stopped when
 * the run ends. It installs nothing: with neither a server nor an install, it says so and the run fails here.
 */
async function startAppium(
  context: StageContext,
  waits: Waits,
): Promise<string | undefined> {
  if (await appiumAnswers(context.signal)) {
    await context.log(`device: Appium already answers at ${APPIUM_URL}`, {
      quiet: true,
    })
    return undefined
  }
  const binary = appiumBinary()
  if (!existsSync(binary)) {
    return `nothing answers ${APPIUM_URL}/status and there is no Appium at ${binary}, so thumbjar cannot drive Safari on the simulator. Install it with \`thumbjar setup ios\`, or start an Appium server with the XCUITest driver on port 4723 yourself.`
  }
  const log = join(context.out, 'appium.log')
  // Its own output, beside the `--log` Appium writes itself: a server that dies before it logs says why only here.
  const descriptor = openSync(join(context.out, 'appium-stdio.log'), 'a')
  let server
  try {
    // Its own process group, so the stop reaches the XCUITest driver and the WebDriverAgent build it starts.
    server = spawn(binary, appiumArgs(log), {
      detached: true,
      stdio: ['ignore', descriptor, descriptor],
      env: {...context.env, APPIUM_HOME: appiumHome()},
    })
  } finally {
    closeSync(descriptor)
  }
  server.unref()
  // A binary Node cannot run at all, one with no execute bit among them, reaches the child as an `error` event and
  // not an exit. Unhandled it would throw out of the event loop and end the run before it closed the simulator, so
  // it is taken here as the preparation failure it is.
  let failed: Error | undefined
  server.once('error', (error: Error) => {
    failed = error
  })
  const running = context.keep(server)
  await context.log(`device: starting Appium, its log in ${log}`, {quiet: true})
  if (
    await appiumReady({
      signal: context.signal,
      exited: () => running.exited || failed !== undefined,
      ...(waits.appium === undefined ? {} : {seconds: waits.appium}),
    })
  ) {
    return undefined
  }
  if (failed !== undefined) {
    return `the Appium server at ${binary} could not be started: ${String(failed)}`
  }
  return running.exited
    ? `the Appium server exited with status ${server.exitCode ?? server.signalCode} before it answered ${APPIUM_URL}/status, see ${log}`
    : `the Appium server did not answer ${APPIUM_URL}/status, see ${log}`
}

function udidOf(context: StageContext): string {
  return context.env.THUMBJAR_IOS_UDID ?? ''
}

function epoch() {
  return Math.floor(Date.now() / 1000)
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** `file`'s text, or `undefined` when it is not there, as `appium.log` is not for a server this run did not start. */
function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

/** Whether `simctl list devices -j` lists `udid` as `Booted`. */
function isBooted(listed: string, udid: string): boolean {
  try {
    const {devices} = JSON.parse(listed) as {devices?: unknown}
    for (const runtime of Object.values(
      (devices ?? {}) as Record<string, unknown>,
    )) {
      for (const device of Array.isArray(runtime) ? runtime : []) {
        const each = device as {udid?: unknown; state?: unknown}
        if (each.udid === udid && each.state === 'Booted') {
          return true
        }
      }
    }
  } catch {}
  return false
}
