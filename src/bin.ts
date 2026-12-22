#!/usr/bin/env node
// The `thumbjar` command. `run` boots the `thumbjar` AVD or simulator when no device is running and closes it after;
// `prepare` runs against an Android device that is booted. `setup` and `serve` need no device.

import {resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {localhostPort} from './device/page-url.ts'
import {isForm} from './ios/form.ts'
import {resolveKeyboard} from './keyboard.ts'

const USAGE = `Usage:
  thumbjar run --device <android|ios> --keyboard <tag> --page <file.html> [--layout <name>] [--form <phone|tablet>] [--port 8765] -- <command...>
      Get the device ready to type <tag> into <file.html>, whose directory it serves, then run <command> with
      THUMBJAR_SESSION naming the device it prepared, and collect diagnostics in out/ under the working
      directory. It exits with <command>'s own status, and retries once when the device never came up.
      --layout names the Gboard layout, for an Android keyboard that has more than one. --device ios takes none.
      On Android the device is the one ANDROID_SERIAL names, else a running emulator of the \`thumbjar\` AVD, else
      that AVD booted for the run.
      --form phone|tablet is iOS-only. Use phone (default) for the thumbjar iPhone or tablet for
      thumbjar-tablet (iPad Pro 11-inch, en-US, portrait). THUMBJAR_IOS_UDID must match that form.
      Run one simulator at a time. The verdict reports the exact model in ranOn.model.
      Only one run at a time can use an out/ directory. A second run for the same directory exits 1 and
      reports the conflict on stderr without changing out/. Wait for the first run to finish and try again.
      iOS uses the Appium server on port 4723, starting the one thumbjar setup
      installed when nothing answers there.
      Either way it closes only a device it booted, and stops itself after 195 minutes, the retry included.

      npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html -- vitest run tests/ja.test.ts
  thumbjar run --device <android|ios> --keyboard <tag> --url <url> [--server <command>] [--layout <name>] [--form <phone|tablet>] -- <command...>
      The same run on the page at <url>, http or https, in place of a page file. With --server, start <command>
      through the shell in this directory first, its output in out/http.log, and stop it when the run ends; the run
      fails when something already answers at <url>, or when <command> exits before <url> answers. Without it,
      <url> must answer already. A localhost <url>'s port is forwarded to an Android device.

      npx thumbjar run --device android --keyboard en-US --url http://localhost:5173/ \
        --server 'vite --host 127.0.0.1 --port 5173 --strictPort' -- vitest run
  thumbjar setup <android|ios> [--with-kvm] [--tablet]
      Prepare this host for the platform you test on. Anything already in place is left as it is.
      android: check for Java 17+, the Android SDK command-line tools and, on Linux, a /dev/kvm this user can open,
      install the pinned emulator, platform-tools and the pinned API 36 Play Store system image, create the thumbjar
      AVD that thumbjar run boots and check the uiautomator2 server jar. Runs on macOS arm64 and Linux x86_64.
      With --with-kvm on Linux, which android takes and ios does not, when this user cannot open /dev/kvm, install a
      udev rule with sudo -n that lets every user open it.
      ios: check for a full Xcode, an installed iOS runtime and the webdriverio peer dependency, create the thumbjar
      simulator on the newest iPhone and runtime, and install the pinned Appium and XCUITest driver into
      ~/.thumbjar/appium. Runs on macOS. thumbjar setup ios --tablet also creates or checks thumbjar-tablet.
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
    options: {
      'with-kvm': {type: 'boolean', default: false},
      'tablet': {type: 'boolean', default: false},
    },
  })
  const [platform] = positionals
  // --with-kvm is about /dev/kvm, which only the Android emulator opens, so `setup ios --with-kvm` is a usage error
  // rather than a flag that does nothing.
  if (
    positionals.length !== 1 ||
    (platform !== 'android' && platform !== 'ios') ||
    (platform === 'android' && values.tablet) ||
    (platform === 'ios' && values['with-kvm'])
  ) {
    usage()
  }
  if (platform === 'android') {
    const {setupAndroid} = await import('./setup/android.ts')
    process.exitCode = await setupAndroid({withKvm: values['with-kvm']})
  } else {
    const {setupIos} = await import('./setup/ios.ts')
    process.exitCode = await setupIos({tablet: values.tablet})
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
  const {values, positionals, tokens} = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      device: {type: 'string'},
      form: {type: 'string'},
      keyboard: {type: 'string'},
      layout: {type: 'string'},
      page: {type: 'string'},
      url: {type: 'string'},
      server: {type: 'string'},
      port: {type: 'string'},
    },
  })
  // The command is the tokens after the first `--`, so a flag of its own is never read as the run's and a
  // word written before the terminator is never taken for part of it. Without a terminator, or with
  // nothing behind it, there is no command.
  const terminator = tokens.find((token) => token.kind === 'option-terminator')
  const command =
    terminator === undefined ? [] : args.slice(terminator.index + 1)
  const {device, form, keyboard, page, url, server} = values
  const port = values.port ?? RUN_PORT
  if (
    command.length === 0 ||
    // Every positional is the command's: a word before `--` belongs to no flag and to no command.
    positionals.length !== command.length ||
    (form !== undefined && (device !== 'ios' || !isForm(form))) ||
    device === undefined ||
    (device !== 'android' && device !== 'ios') ||
    keyboard === undefined ||
    // One page: a file the run serves, or a URL, http or https, that a server answers on.
    (page === undefined) === (url === undefined) ||
    (url !== undefined && !webUrl(url)) ||
    // --server serves the URL and --port is in it, so neither goes with --page or without --url.
    (server !== undefined && (url === undefined || server.trim() === '')) ||
    (url !== undefined && values.port !== undefined) ||
    // --layout names a Gboard layout, which only Android has, so `--device ios --layout` is a usage error
    // rather than an option the run accepts and never acts on.
    (device === 'ios' && values.layout !== undefined) ||
    !/^\d+$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  ) {
    usage()
  }
  const keyboardOptions = resolveKeyboard(keyboard, values.layout)
  const {run} = await import('./run/run.ts')
  return run(
    {
      ...keyboardOptions,
      ...(device === 'ios' ? {device, form: form ?? 'phone'} : {device}),
      ...(url === undefined
        ? {
            page: resolve(page!),
            // The port as the server prints it, which `run` waits for: `08765` is 8765.
            port: String(Number(port)),
          }
        : {url, ...(server === undefined ? {} : {server})}),
      command: command as [string, ...string[]],
    },
    {boot: true},
  )
}

/** Whether `text` is an absolute http or https URL. */
function webUrl(text: string): boolean {
  const parsed = URL.parse(text)
  return parsed?.protocol === 'http:' || parsed?.protocol === 'https:'
}

function usage(): never {
  console.error(USAGE)
  process.exit(2)
}
