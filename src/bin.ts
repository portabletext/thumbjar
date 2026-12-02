#!/usr/bin/env node
// The `thumbjar` command. `run` boots the `thumbjar` AVD when no device is running and closes it after; the other
// device commands run against one that is booted. `setup`, `serve`, `fetch-u2-jar` and the `ci android` commands
// other than `run` need no device.

import {appendFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {localhostPort} from './device/page-url.ts'

const USAGE = `Usage:
  thumbjar run <file> [--config vitest.config.ts] [--port 8765]
      Find the one Android device project in the Vitest config that includes <file>, serve its page's directory,
      prepare the device for its keyboard, run <file> under its cap and collect diagnostics in out/ under the
      Vitest root. The device is the one ANDROID_SERIAL names, else a running emulator of the \`thumbjar\` AVD, else
      that AVD booted for the run and closed when it ends.
  thumbjar setup [--api 36]
      Check for Java 17+ and the Android SDK command-line tools, install the pinned emulator, platform-tools
      and the API <api> Play Store system image for this host's CPU, and create the thumbjar AVD that thumbjar run
      boots, then check adb and emulator are on PATH. Anything already in place is left as it is. Runs on macOS arm64
      and Linux x86_64.
  thumbjar serve <dir> [--port 8765]
      Serve a built page directory over HTTP, one log line per request.

The other commands, \`fetch-u2-jar\`, \`prepare\` and \`ci android ...\`, are what \`thumbjar run\` and the Android
GitHub action call internally. They are not for direct use and may change in any release.`

// The internal commands:
//
// fetch-u2-jar
//     Download the uiautomator2 server jar unless the calling package's cache already holds it with its pinned
//     hash, and check its hash before the emulator boots.
// prepare --keyboard ja|en --page-url <url> [--out-dir out] [--booted <epoch seconds>] [--reused]
//     Prepare a booted emulator: keep Play Store from updating apps, wait out the post-boot ANR storm, set up
//     Chrome and Gboard, add the Japanese layout for `--keyboard ja` and wait until Gboard has loaded its Japanese
//     dictionary, at most 360 seconds after --booted, when the emulator came online, or after the prep started
//     without it, check that <url> answers and reverse its port to the device when it is on localhost. With
//     --reused, for an emulator that was already running with Japanese set up, it restarts Gboard and waits for
//     the load that restart logs, since the boot's own may have left the log long ago.
// ci android run <file> [--config vitest.config.ts] [--port 8765]
//     What the Android action runs inside the emulator runner: `thumbjar run` on adb's default device, the runner's
//     emulator, never booting or closing one.
// ci android retry [--config vitest.config.ts]
//     After a failed run in CI, read timing.txt in the run's out directory and exit 0 when the run should be
//     retried once on a fresh emulator: its emulator never booted, adb lost the device, or Gboard's Japanese setup
//     failed or its dictionary never loaded. It then appends a `RETRY` line, so the retry's lines follow it. Exit 1
//     after any other failure, a test failure included, and after a retry.
// ci android artifact <file> [--config vitest.config.ts] --api <level> --attempt <n>
//     Print the `name` and `path` outputs for uploading the run's out directory:
//     `thumbjar-android-<file>-api<level>-<n>`, with each character an artifact name cannot hold replaced by `-`.
// ci android sdk-cache-key --api <level>
//     Read `sdkmanager --list` from stdin and print the `key` and `path` outputs for caching the system image under
//     $ANDROID_HOME, keyed by the revision `sdkmanager` would install now. Print nothing when the list has no such
//     image or the SDK already holds one, so the action skips the cache.
// ci android check-emulator --build <id>
//     Exit 1 unless $ANDROID_HOME/emulator/source.properties names emulator build <id>, the one the action pinned.

// The port `thumbjar run` serves the page on without --port, which the Android action's runs never pass. Its retry and
// artifact steps read the config with this port, in the environment those runs read it in.
const RUN_PORT = '8765'

const [command, ...rest] = process.argv.slice(2)

if (command === 'fetch-u2-jar') {
  await import('./prepare/fetch-u2-jar.ts')
} else if (command === 'serve') {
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
    options: {api: {type: 'string', default: '36'}},
  })
  if (positionals.length !== 0 || !/^\d+$/.test(values.api)) {
    usage()
  }
  const {setup} = await import('./setup/setup.ts')
  process.exitCode = await setup({api: values.api})
} else if (command === 'run') {
  process.exitCode = await runCommand(rest, true)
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
    pageUrl: values['page-url'],
    port: localhostPort(values['page-url']) ?? '',
    out: resolve(values['out-dir']),
    booted: Number(values.booted ?? Math.floor(Date.now() / 1000)),
    ...(values.reused ? {reused: true} : {}),
  })
} else if (command === 'ci' && rest[0] === 'android' && rest[1] === 'run') {
  // The emulator runner boots the one emulator and closes it, so the run never boots one.
  process.exitCode = await runCommand(rest.slice(2), false)
} else if (command === 'ci' && rest[0] === 'android' && rest[1] === 'retry') {
  const {values} = parseArgs({
    args: rest.slice(2),
    options: {config: {type: 'string', default: 'vitest.config.ts'}},
  })
  const [{retryAfter}, {outDirectory}] = await Promise.all([
    import('./run/retry.ts'),
    import('./run/run.ts'),
  ])
  const out = await outDirectory(values.config, RUN_PORT)
  // A run whose emulator never booted never started `thumbjar run`, which writes the file.
  const decision = retryAfter(read(join(out, 'timing.txt')))
  if (decision.retry) {
    process.stdout.write(`${decision.line}\n`)
    mkdirSync(out, {recursive: true})
    appendFileSync(join(out, 'timing.txt'), 'RETRY\n')
  } else {
    process.stdout.write(
      'NO_RETRY: the run failed on a reachable device, or was already a retry\n',
    )
    process.exitCode = 1
  }
} else if (
  command === 'ci' &&
  rest[0] === 'android' &&
  rest[1] === 'artifact'
) {
  const {values, positionals} = parseArgs({
    args: rest.slice(2),
    allowPositionals: true,
    options: {
      config: {type: 'string', default: 'vitest.config.ts'},
      api: {type: 'string'},
      attempt: {type: 'string'},
    },
  })
  if (
    positionals.length !== 1 ||
    values.api === undefined ||
    !/^\d+$/.test(values.api) ||
    values.attempt === undefined ||
    !/^\d+$/.test(values.attempt)
  ) {
    usage()
  }
  const {outDirectory} = await import('./run/run.ts')
  const out = await outDirectory(values.config, RUN_PORT)
  // upload-artifact rejects these in a name.
  const file = positionals[0]!.replaceAll(/[":<>|*?\r\n\\/]/g, '-')
  process.stdout.write(
    `name=thumbjar-android-${file}-api${values.api}-${values.attempt}\npath=${out}\n`,
  )
} else if (
  command === 'ci' &&
  rest[0] === 'android' &&
  rest[1] === 'sdk-cache-key'
) {
  const {values} = parseArgs({
    args: rest.slice(2),
    options: {api: {type: 'string'}},
  })
  const sdk = process.env.ANDROID_HOME
  if (values.api === undefined || !/^\d+$/.test(values.api) || !sdk) {
    usage()
  }
  const {sdkCacheKey, systemImagePath} = await import('./run/sdk-cache.ts')
  const key = sdkCacheKey(
    readFileSync(0, 'utf8'),
    values.api,
    process.env.RUNNER_OS ?? process.platform,
  )
  const path = join(sdk, systemImagePath(values.api))
  if (key === undefined) {
    console.error(
      `SDK_CACHE: \`sdkmanager --list\` lists no ${systemImagePath(values.api)} image, skipping the cache`,
    )
  } else if (existsSync(path)) {
    // A restore would overwrite the image the runner image ships.
    console.error(`SDK_CACHE: the SDK already has ${path}, skipping the cache`)
  } else {
    process.stdout.write(`key=${key}\npath=${path}\n`)
  }
} else if (
  command === 'ci' &&
  rest[0] === 'android' &&
  rest[1] === 'check-emulator'
) {
  const {values} = parseArgs({
    args: rest.slice(2),
    options: {build: {type: 'string'}},
  })
  const sdk = process.env.ANDROID_HOME
  if (values.build === undefined || !/^\d+$/.test(values.build) || !sdk) {
    usage()
  }
  const {emulatorMismatch} = await import('./run/emulator-check.ts')
  const properties = join(sdk, 'emulator', 'source.properties')
  const mismatch = emulatorMismatch(
    existsSync(properties) ? readFileSync(properties, 'utf8') : undefined,
    values.build,
  )
  if (mismatch === undefined) {
    process.stdout.write(
      `EMULATOR_CHECKED: ${properties} names the pinned build ${values.build}\n`,
    )
  } else {
    process.stdout.write(`EMULATOR_NOT_PINNED: ${mismatch}\n`)
    process.exitCode = 1
  }
} else {
  usage()
}

async function runCommand(args: string[], boot: boolean): Promise<number> {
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
    {boot},
  )
}

function read(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }
    throw error
  }
}

function usage(): never {
  console.error(USAGE)
  process.exit(2)
}
