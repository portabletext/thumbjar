// What `thumbjar run` does on iOS at the points the platforms differ: the simulator, the Simulator.app and the
// Appium server the tests drive Safari through, the device check and the diagnostics. The stages around them,
// which both platforms share, are in ../run.ts.

import {spawn} from 'node:child_process'
import {
  existsSync,
  openSync,
  closeSync,
  readFileSync,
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
import {within} from '../../process.ts'
import {readCalls, readTests} from '../../records.ts'
import APPIUM from '../../setup/appium-pin.json' with {type: 'json'}
import {parseRanOn, type RanOn} from '../../verdict.ts'
import type {Backend, StageContext} from '../backend.ts'
import {
  appiumAnswers,
  appiumArgs,
  appiumBinary,
  appiumHome,
  appiumReady,
  appiumStatus,
  APPIUM_URL,
  installedVersion,
} from './appium.ts'
import {chooseDevice} from './device.ts'
import {keyboardsChanged, keyboardsFor} from './keyboards.ts'
import {hasProcessList, safariRunning} from './launchctl.ts'
import {plistStrings, readPlistKey, simulatorDeviceType} from './plist.ts'
import {inspectorEvents, prepDiagnostics} from './prep-diagnostics.ts'
import {retryAfter} from './retry.ts'
import {noSessionOpened} from './session.ts'
import {
  deviceTypeName,
  runtimeBuild,
  simulatorDirectory,
  simulatorPreferences,
  XCRUN,
} from './simctl.ts'
import {validatedRunner, wdaTarget} from './wda.ts'

/** Safari's bundle identifier, the defaults domain TipKit reads its switch out of as Safari launches. */
const SAFARI = 'com.apple.mobilesafari'
const HIDE_ALL_TIPS = 'com.apple.TipKit.HideAllTips'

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
    choose: ({execute, ...options}) => chooseDevice(execute, options),

    prepare: async (context) => {
      // Marked before anything runs, so the simulator log a failure reads back covers the whole preparation:
      // `log stream` dies on a GitHub runner, and `log show --start` needs the window named after the fact.
      const started = Date.now()
      const found = await readKeyboards(context)
      const changed = settledKeyboards(context, found)
      writeSimulatorFacts(context, found, changed)
      const fail = async (failure: string) => {
        const line = `PREP FAILED: ${failure}`
        await context.log(line)
        // After the reason and before the run shuts this simulator down, since nothing later in the run drives
        // it. They say nothing about why the preparation failed, so they never replace the reason it gives:
        // their own notes are in `prep-diagnostics.txt` too, and a stop that cuts the logging of them short
        // leaves the failure the stage already has rather than becoming a rejected preparation.
        try {
          for (const note of await prepDiagnostics(
            context,
            udidOf(context),
            started,
          )) {
            await context.log(`device: prep diagnostics, ${note}`, {
              quiet: true,
            })
          }
        } catch {}
        return {status: 1, failure: line, timing: [line]}
      }
      // Before the stages below: a simulator whose keyboards iOS rewrote is one no later stage can put right.
      if (changed !== undefined) {
        return fail(changed)
      }
      let startedAppium = false
      for (const stage of [
        noHardwareKeyboard,
        noSafariTips,
        (context: StageContext) => openSimulatorApp(context, waits),
        (context: StageContext) =>
          startAppium(context, waits, () => {
            startedAppium = true
          }),
        // Last, since it drives Safari through the Appium the stage above left listening.
        mapKeyboard,
      ]) {
        const failure = await stage(context)
        if (failure !== undefined) {
          return fail(failure)
        }
      }
      const ranOn = await iosRanOn(context, found, startedAppium)
      return {status: 0, ...(ranOn === undefined ? {} : {ranOn})}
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
          readCalls(context.out),
          readText(join(context.out, 'appium.log')),
          readTests(context.out),
        )
      ) {
        context.timing('PREP NO_SESSION')
      }
      if (context.env.ATTACH_TIMELINE !== '1') {
        return
      }
      try {
        await inspectorEvents(context, udidOf(context), signal)
      } catch {
        // The diagnostic must not replace the test outcome.
      }
    },

    retryAfter,
  }
}

export const ios = iosBackend()

/** The booted simulator's `AppleKeyboards`, as iOS left it, or `undefined` when plutil could not read it. */
async function readKeyboards(
  context: StageContext,
): Promise<string[] | undefined> {
  return plistStrings(
    await readPlistKey(context.execute, {
      plist: join(
        simulatorPreferences(udidOf(context)),
        '.GlobalPreferences.plist',
      ),
      key: 'AppleKeyboards',
      signal: context.signal,
    }),
  )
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
 * Takes Safari's one-time tips away, before the stages below bring up anything that launches Safari. A fresh
 * simulator's Safari shows its "View Bookmarks, Share Menu, and Open Tabs" tip as a popover over the page, and the
 * popover's dismiss region takes the session's first tap on the field: the field never focuses and the keyboard
 * never comes up.
 *
 * `com.apple.TipKit.HideAllTips` is TipKit's own "make sure that no tips show" switch, the defaults key its
 * `-com.apple.TipKit.HideAllTips 1` launch argument stands for (WWDC23 session 10229). TipKit reads it as the app
 * launches, out of the app's own defaults, so the domain is Safari's bundle identifier and the write only counts
 * when it is in before the launch. Appium launches Safari itself, so before Appium is the moment there is.
 *
 * Once the switch is written, a Safari that is already running is stopped. A simulator that is reused keeps
 * running between runs, and the Safari on it may have launched before the switch was there, which is a Safari
 * that still shows the tip and that a later session attaches to. The guard reads the simulator's process list
 * first, which is cheap (2 to 13 seconds in the device probe), and runs `simctl terminate` only when the list has
 * a Safari with a live PID: terminating a Safari that is not running can take minutes right after a boot. A
 * list that cannot be read, or that is not a process list, fails the preparation, because it cannot show that no
 * Safari is running. A terminate that finds Safari gone by then (status 3, "found nothing to terminate") is fine.
 */
async function noSafariTips(
  context: StageContext,
): Promise<string | undefined> {
  const udid = udidOf(context)
  const bounds = {
    seconds: SIMCTL_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    signal: context.signal,
  }
  const written = await context.execute(
    XCRUN,
    [
      'simctl',
      'spawn',
      udid,
      'defaults',
      'write',
      SAFARI,
      HIDE_ALL_TIPS,
      '-bool',
      'true',
    ],
    bounds,
  )
  if (written.status !== 0) {
    return `\`xcrun simctl spawn <udid> defaults write ${SAFARI} ${HIDE_ALL_TIPS} -bool true\` exited with status ${written.status}${
      written.stderr.trim() ? `: ${written.stderr.trim()}` : ''
    }`
  }
  const listed = await context.execute(
    XCRUN,
    ['simctl', 'spawn', udid, 'launchctl', 'list'],
    bounds,
  )
  if (listed.status !== 0) {
    return `\`xcrun simctl spawn <udid> launchctl list\` exited with status ${listed.status}${
      listed.stderr.trim() ? `: ${listed.stderr.trim()}` : ''
    }`
  }
  if (!hasProcessList(listed.stdout)) {
    return '`xcrun simctl spawn <udid> launchctl list` printed unrecognised launchctl list output'
  }
  if (!safariRunning(listed.stdout)) {
    return undefined
  }
  const stopped = await context.execute(
    XCRUN,
    ['simctl', 'terminate', udid, SAFARI],
    bounds,
  )
  const gone =
    stopped.status === 3 && /found nothing to terminate/i.test(stopped.stderr)
  return stopped.status === 0 || gone
    ? undefined
    : `\`xcrun simctl terminate <udid> ${SAFARI}\` exited with status ${stopped.status}${
        stopped.stderr.trim() ? `: ${stopped.stderr.trim()}` : ''
      }`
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

async function selectWebDriverAgent(context: StageContext) {
  const {env, execute, signal} = context
  const runtime = env.THUMBJAR_IOS_VERSION ?? 'unknown'
  const xcode = await execute('xcodebuild', ['-version'], {
    seconds: COMMAND_READ_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    signal,
  }).catch(() => undefined)
  signal.throwIfAborted()
  const tools =
    xcode?.status === 0 && xcode.stdout.trim()
      ? xcode.stdout.trim().replaceAll('\n', ' ')
      : 'Xcode unknown'
  let identity = 'unknown version'
  let mode: string
  try {
    const {version, arch, directory} = await wdaTarget(execute, signal)
    identity = `${version} (${arch})`
    if (Number(runtime.split('.')[0]) >= 17) {
      env.THUMBJAR_IOS_WDA_PATH = await validatedRunner(
        execute,
        directory,
        arch,
        signal,
      )
      mode = 'prebuilt'
    } else {
      mode = 'Xcode build (prebuilt requires iOS 17 or later)'
    }
  } catch (error) {
    signal.throwIfAborted()
    mode = `Xcode build (${reason(error)}; rerun thumbjar setup ios)`
  }
  await context.log(
    `device: WebDriverAgent ${identity}: ${mode}, iOS ${runtime}, ${tools}`,
  )
}

/**
 * Leaves an Appium XCUITest server listening on 4723: the one that already answers there, as a developer who keeps
 * one running has, else the one `thumbjar setup ios` installed, started with its log in `appium.log` and stopped when
 * the run ends. It installs nothing: with neither a server nor an install, it says so and the run fails here.
 */
async function startAppium(
  context: StageContext,
  waits: Waits,
  started: () => void,
): Promise<string | undefined> {
  delete context.env.THUMBJAR_IOS_WDA_PATH
  if (await appiumAnswers(context.signal)) {
    await context.log(`device: Appium already answers at ${APPIUM_URL}`, {
      quiet: true,
    })
    await context.log(
      `device: WebDriverAgent: external Appium chooses the launch mode and version (iOS ${context.env.THUMBJAR_IOS_VERSION ?? 'unknown'})`,
    )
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
    const args = appiumArgs(
      log,
      context.env.ATTACH_TIMELINE === '1' ? 'debug' : 'info',
    )
    server = spawn(binary, args, {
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
  started()
  await context.log(`device: starting Appium, its log in ${log}`, {quiet: true})
  if (
    await appiumReady({
      signal: context.signal,
      exited: () => running.exited || failed !== undefined,
      ...(waits.appium === undefined ? {} : {seconds: waits.appium}),
    })
  ) {
    await selectWebDriverAgent(context)
    return undefined
  }
  if (failed !== undefined) {
    return `the Appium server at ${binary} could not be started: ${String(failed)}`
  }
  return running.exited
    ? `the Appium server exited with status ${server.exitCode ?? server.signalCode} before it answered ${APPIUM_URL}/status, see ${log}`
    : `the Appium server did not answer ${APPIUM_URL}/status, see ${log}`
}

/**
 * Writes `out/thumbjar-keys.json`, the map of the simulator's keyboard that `.type(text)` follows, before any test
 * runs. The map comes from the cache in `~/.thumbjar` for this simulator runtime, or is walked in a Safari session
 * of its own through the Appium the stage before this one left listening.
 *
 * The walk itself takes no signal: it drives Appium over HTTP, whose own session timeouts bound it, so the run's
 * stop reaches it only between stages. The stop is read here before the walk starts, so a run already stopped
 * opens no session.
 */
async function mapKeyboard(context: StageContext): Promise<string | undefined> {
  context.signal.throwIfAborted()
  await context.log('device: mapping the simulator keyboard for its key map', {
    quiet: true,
  })
  // Where the map came from, cache or walk, as its own line in `phases.log` beside the stage's. They are
  // written on the way out either way, so a map the walk found but could not publish still says where from.
  const notes: string[] = []
  const flush = async () => {
    for (const note of notes.splice(0)) {
      await context.log(`device: ${note}`, {quiet: true})
    }
  }
  try {
    const iosKeyMap = await keyMapper()
    const map = await iosKeyMap(
      context.keyboard,
      context.out,
      context.env,
      (message) => notes.push(message),
    )
    await flush()
    await context.log(`device: the iOS key map holds ${map.pages.length} pages`)
  } catch (error) {
    return `the simulator's keyboard could not be mapped: ${reason(error)}`
  } finally {
    await flush()
  }
  return undefined
}

/**
 * The key map walk, loaded here rather than at the top of this file: it imports the optional `webdriverio`
 * peer, which a consumer driving an Appium of their own need not have installed, and the stage this is
 * loaded in turns that into the preparation failure it is instead of a rejected `prepare()`.
 */
async function keyMapper(): Promise<
  (typeof import('../../ios/keys.ts'))['iosKeyMap']
> {
  try {
    return (await import('../../ios/keys.ts')).iosKeyMap
  } catch (error) {
    throw new Error(
      `thumbjar needs the optional \`webdriverio\` peer dependency to drive Safari, see the thumbjar README: ${reason(error)}`,
    )
  }
}

/**
 * What the prepared simulator runs: its iOS version from the runtime device selection chose, that runtime's build,
 * its device type's name, the keyboards it came up with, and the Appium server's version, with the XCUITest
 * driver's for a server this run started from the `thumbjar setup ios` install. Each read has its own field, left
 * out when the read fails, and all of them together get {@link COMMAND_READ_SECONDS}, so recording them never
 * fails or holds up the run. A stop while they run ends the preparation as it does in every stage.
 */
async function iosRanOn(
  context: StageContext,
  keyboards: string[] | undefined,
  startedAppium: boolean,
): Promise<RanOn | undefined> {
  const version = context.env.THUMBJAR_IOS_VERSION
  const list = async (
    what: 'runtimes' | 'devicetypes',
    signal: AbortSignal,
  ) => {
    const listed = await context.execute(
      XCRUN,
      ['simctl', 'list', what, '-j'],
      {
        seconds: COMMAND_READ_SECONDS,
        killAfter: COMMAND_KILL_SECONDS,
        signal,
      },
    )
    return listed.status === 0 ? listed.stdout : undefined
  }
  const settled = <Value>(promise: Promise<Value>) =>
    promise.catch(() => undefined)
  const ranOn = await within(
    COMMAND_READ_SECONDS,
    COMMAND_KILL_SECONDS,
    context.signal,
    async (signal) => {
      const [runtimes, types, type, status] = await Promise.all([
        version === undefined ? undefined : settled(list('runtimes', signal)),
        settled(list('devicetypes', signal)),
        settled(
          simulatorDeviceType(
            context.execute,
            join(simulatorDirectory(udidOf(context)), 'device.plist'),
            {signal},
          ),
        ),
        settled(appiumStatus(signal)),
      ])
      return parseRanOn({
        os: version === undefined ? undefined : `iOS ${version}`,
        build:
          version === undefined || runtimes === undefined
            ? undefined
            : runtimeBuild(
                runtimes,
                `com.apple.CoreSimulator.SimRuntime.iOS-${version.replaceAll('.', '-')}`,
              ),
        model:
          !type || !('identifier' in type) || types === undefined
            ? undefined
            : deviceTypeName(types, type.identifier),
        keyboard: keyboards?.join(' '),
        appium: status?.version,
        driver: startedAppium
          ? installedVersion(
              join(appiumHome(), 'node_modules', APPIUM.driver.package),
            )
          : undefined,
      })
    },
  ).catch(() => undefined)
  // The reads above turn their failures, a stop included, into missing fields, so the stop is read here.
  context.signal.throwIfAborted()
  return ranOn
}

/** `error`'s message, the reason a preparation failure names. */
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function udidOf(context: StageContext): string {
  return context.env.THUMBJAR_IOS_UDID ?? ''
}

function epoch() {
  return Math.floor(Date.now() / 1000)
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
