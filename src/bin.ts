#!/usr/bin/env node
// The `thumbjar` command. `run` boots the `thumbjar` AVD when no device is running and closes it after; `prepare` runs
// against one that is booted. `setup` and `serve` need no device.

import {resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {localhostPort} from './device/page-url.ts'

const USAGE = `Usage:
  thumbjar run <file> [--config vitest.config.ts] [--port 8765]
      Find the one Android device project in the Vitest config that includes <file>, serve its page's directory,
      prepare the device for its keyboard, run <file> under its cap and collect diagnostics in out/ under the
      Vitest root. The device is the one ANDROID_SERIAL names, else a running emulator of the \`thumbjar\` AVD, else
      that AVD booted for the run and closed when it ends.
  thumbjar setup [--api 36] [--with-kvm]
      Check for Java 17+, the Android SDK command-line tools and, on Linux, a /dev/kvm this user can open, install
      the pinned emulator, platform-tools and a pinned Play Store system image for API 34, 35 or 36, create the
      thumbjar AVD that thumbjar run boots and check the uiautomator2 server jar. Anything already in place is left
      as it is. With --with-kvm on Linux, when this user cannot open /dev/kvm, install a udev rule with sudo -n that
      lets every user open it. Runs on macOS arm64 and Linux x86_64.
  thumbjar serve <dir> [--port 8765]
      Serve a built page directory over HTTP, one log line per request.

The other command, \`prepare\`, is what \`thumbjar run\` calls internally. It is not for direct use and may
change in any release.`

// The internal command:
//
// prepare --keyboard ja|en --page-url <url> [--out-dir out] [--booted <epoch seconds>] [--reused]
//     Prepare a booted emulator: keep Play Store from updating apps, wait out the post-boot ANR storm, set up
//     Chrome and Gboard, add the Japanese layout for `--keyboard ja` and wait until Gboard has loaded its Japanese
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
    options: {
      'api': {type: 'string', default: '36'},
      'with-kvm': {type: 'boolean', default: false},
    },
  })
  if (positionals.length !== 0 || !/^\d+$/.test(values.api)) {
    usage()
  }
  const {setup} = await import('./setup/setup.ts')
  process.exitCode = await setup({
    api: values.api,
    withKvm: values['with-kvm'],
  })
} else if (command === 'run') {
  process.exitCode = await runCommand(rest)
} else if (command === 'prepare') {
  const {values} = parseArgs({
    args: rest,
    options: {
      'keyboard': {type: 'string'},
      'page-url': {type: 'string'},
      'out-dir': {type: 'string', default: 'out'},
      'booted': {type: 'string'},
      'reused': {type: 'boolean'},
    },
  })
  if (
    (values.keyboard !== 'ja' && values.keyboard !== 'en') ||
    values['page-url'] === undefined ||
    (values.booted !== undefined && !/^\d+$/.test(values.booted))
  ) {
    usage()
  }
  const {prepare} = await import('./prepare/prepare.ts')
  process.exitCode = await prepare({
    keyboard: values.keyboard,
    discoverKeys: process.env.THUMBJAR_DISCOVER_KEYS === '1',
    pageUrl: values['page-url'],
    port: localhostPort(values['page-url']) ?? '',
    out: resolve(values['out-dir']),
    booted: Number(values.booted ?? Math.floor(Date.now() / 1000)),
    ...(values.reused ? {reused: true} : {}),
  })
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
