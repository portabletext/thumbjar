#!/usr/bin/env node
// The `thumbjar` command. `run` boots the `thumbjar` AVD or simulator when no device is running and closes it after;
// `prepare` runs against an Android device that is booted. `setup` and `serve` need no device.

import {resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {localhostPort} from './device/page-url.ts'
import {resolveKeyboard} from './keyboard.ts'

const USAGE = `Usage:
  thumbjar run <file> [--config vitest.config.ts] [--port 8765]
      Find the one device project in the Vitest config that includes <file>, serve its page's directory, get the
      device ready for its keyboard, run <file> under its cap and collect diagnostics in out/ under the Vitest
      root. It retries once when the device never came up, and never after a test failure.
      On Android the device is the one ANDROID_SERIAL names, else a running emulator of the \`thumbjar\` AVD, else
      that AVD booted for the run.
      On iOS it is the simulator THUMBJAR_IOS_UDID names, else the one named \`thumbjar\`, booted with the
      project's keyboards enabled. It uses the Appium server on port 4723, starting the one thumbjar setup
      installed when nothing answers there.
      Either way it closes only a device it booted.
  thumbjar setup <android|ios> [--with-kvm]
      Prepare this host for the platform you test on. Anything already in place is left as it is.
      android: check for Java 17+, the Android SDK command-line tools and, on Linux, a /dev/kvm this user can open,
      install the pinned emulator, platform-tools and the pinned API 36 Play Store system image, create the thumbjar
      AVD that thumbjar run boots and check the uiautomator2 server jar. Runs on macOS arm64 and Linux x86_64.
      With --with-kvm on Linux, which android takes and ios does not, when this user cannot open /dev/kvm, install a
      udev rule with sudo -n that lets every user open it.
      ios: check for a full Xcode, an installed iOS runtime and the webdriverio peer dependency, create the thumbjar
      simulator on the newest iPhone and runtime, and install the pinned Appium and XCUITest driver into
      ~/.thumbjar/appium. Runs on macOS.
  thumbjar serve <dir> [--port 8765]
      Serve a built page directory over HTTP, one log line per request.
  thumbjar --help
      Print this help.`

// The internal command:
//
// prepare --keyboard <tag> [--layout <name>] --page-url <url> [--out-dir out] [--booted <epoch seconds>] [--reused]
//     Prepare a booted emulator: keep Play Store from updating apps, wait out the post-boot ANR storm, set up
//     Chrome and Gboard, add the Japanese layout for `--keyboard ja-JP` and wait until Gboard has loaded its Japanese
//     dictionary, at most 360 seconds after --booted, when the emulator came online, or after the prep started
//     without it, check that <url> answers and reverse its port to the device when it is on localhost. With
//     --reused, for an emulator that was already running with Japanese set up, it restarts Gboard and waits for
//     the load that restart logs, since the boot's own may have left the log long ago.

// The port `thumbjar run` serves the page on without --port.
const RUN_PORT = '8765'

const [command, ...rest] = process.argv.slice(2)

if (command === 'serve') {
  const {values, positionals} = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {port: {type: 'string', default: '8765'}},
  })
  if (positionals.length !== 1) {
    usage()
  }
  process.argv = [process.argv[0]!, 'serve', positionals[0]!, values.port]
  await import('./prepare/serve.ts')
} else if (command === 'setup') {
  const {values, positionals} = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {'with-kvm': {type: 'boolean', default: false}},
  })
  const [platform] = positionals
  // --with-kvm is about /dev/kvm, which only the Android emulator opens, so `setup ios --with-kvm` is a usage error
  // rather than a flag that does nothing.
  if (
    positionals.length !== 1 ||
    (platform !== 'android' && platform !== 'ios') ||
    (platform === 'ios' && values['with-kvm'])
  ) {
    usage()
  }
  if (platform === 'android') {
    const {setupAndroid} = await import('./setup/android.ts')
    process.exitCode = await setupAndroid({withKvm: values['with-kvm']})
  } else {
    const {setupIos} = await import('./setup/ios.ts')
    process.exitCode = await setupIos()
  }
} else if (command === 'run') {
  process.exitCode = await runCommand(rest)
} else if (command === 'prepare') {
  const {values} = parseArgs({
    args: rest,
    options: {
      'keyboard': {type: 'string'},
      'layout': {type: 'string'},
      'page-url': {type: 'string'},
      'out-dir': {type: 'string', default: 'out'},
      'booted': {type: 'string'},
      'reused': {type: 'boolean'},
    },
  })
  if (
    values.keyboard === undefined ||
    values['page-url'] === undefined ||
    (values.booted !== undefined && !/^\d+$/.test(values.booted))
  ) {
    usage()
  }
  const keyboardOptions = resolveKeyboard(values.keyboard, values.layout)
  const {prepare} = await import('./prepare/prepare.ts')
  process.exitCode = await prepare({
    ...keyboardOptions,
    pageUrl: values['page-url'],
    port: localhostPort(values['page-url']) ?? '',
    out: resolve(values['out-dir']),
    booted: Number(values.booted ?? Math.floor(Date.now() / 1000)),
    ...(values.reused ? {reused: true} : {}),
  })
} else if (command === '--help' || command === '-h') {
  process.stdout.write(`${USAGE}\n`)
} else {
  usage()
}

async function runCommand(args: string[]): Promise<number> {
  const {values, positionals} = parseArgs({
    args,
    allowPositionals: true,
    options: {
      config: {type: 'string', default: 'vitest.config.ts'},
      port: {type: 'string', default: RUN_PORT},
    },
  })
  if (
    positionals.length !== 1 ||
    !/^\d+$/.test(values.port) ||
    Number(values.port) < 1 ||
    Number(values.port) > 65535
  ) {
    usage()
  }
  const {run} = await import('./run/run.ts')
  return run(
    {
      file: positionals[0]!,
      config: values.config,
      port: values.port,
    },
    {boot: true},
  )
}

function usage(): never {
  console.error(USAGE)
  process.exit(2)
}
