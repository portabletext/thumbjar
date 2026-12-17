import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {join} from 'node:path'
import {DIAGNOSTICS_SECONDS, COMMAND_KILL_SECONDS} from '../device/budget.ts'
import {execute} from '../process.ts'
import {RAN_ON_FILE} from '../records.ts'
import {androidSdk} from '../run/sdk.ts'
import {AVD, avdConfigValue, avdHome, avdName} from '../setup/android.ts'
import {imageRevision} from '../setup/install-system-image.ts'
import {parseRanOn, type RanOn} from '../verdict.ts'

/** What `diagnose` read about the device, which `ran-on.json` records. */
export type Readings = {
  release?: string
  sdk?: string
  fingerprint?: string
  model?: string
  gboard?: string
  chrome?: string
  avd?: string
}

/**
 * Writes `diagnose.txt` from the device, and fills `readings` with what it read on the way, so a deadline that
 * cuts it short still leaves the readings it had.
 */
export async function diagnose(
  out: string,
  signal: AbortSignal,
  env?: NodeJS.ProcessEnv,
  readings: Readings = {},
) {
  const file = join(out, 'diagnose.txt')
  writeFileSync(file, '')
  const print = (text: string) => {
    appendFileSync(file, text)
    process.stdout.write(text)
  }
  const adb = async (
    args: string[],
    filter?: (text: string) => string,
    merge = false,
  ) => {
    const result = await execute('adb', args, {
      seconds: DIAGNOSTICS_SECONDS,
      killAfter: COMMAND_KILL_SECONDS,
      signal,
      ...(env === undefined ? {} : {env}),
      merge,
      ...(filter ? {} : {stdout: (chunk) => print(chunk.toString())}),
      stderr: (chunk) => {
        if (!merge) {
          print(chunk.toString())
        }
      },
    })
    if (filter) {
      print(filter(result.stdout))
    }
    return result.status === 0 ? result.stdout : undefined
  }
  const read = (key: keyof Readings, value: string | undefined) => {
    const text = value?.trim()
    if (text) {
      readings[key] = text
    }
  }
  print('== build\n')
  read('fingerprint', await adb(['shell', 'getprop', 'ro.build.fingerprint']))
  read('sdk', await adb(['shell', 'getprop', 'ro.build.version.sdk']))
  read('release', await adb(['shell', 'getprop', 'ro.build.version.release']))
  read('model', await adb(['shell', 'getprop', 'ro.product.model']))
  print('== avd\n')
  const avd = await adb(['emu', 'avd', 'name'])
  read('avd', avd === undefined ? undefined : avdName(avd))
  print('== locale\n')
  await adb(['shell', 'getprop', 'persist.sys.locale'])
  await adb(['shell', 'settings', 'get', 'system', 'system_locales'])
  print('== ime list -s\n')
  await adb(['shell', 'ime', 'list', '-s'])
  print('== default_input_method\n')
  await adb(['shell', 'settings', 'get', 'secure', 'default_input_method'])
  print('== enabled_input_methods\n')
  await adb(['shell', 'settings', 'get', 'secure', 'enabled_input_methods'])
  print('== gboard\n')
  const gboard = await adb(
    ['shell', 'dumpsys', 'package', 'com.google.android.inputmethod.latin'],
    (text) => lines(text, /versionName|versionCode/, 2),
  )
  read('gboard', gboard === undefined ? undefined : versionName(gboard))
  print('== chrome\n')
  const chrome = await adb(
    ['shell', 'dumpsys', 'package', 'com.android.chrome'],
    (text) => lines(text, /versionName/, 1),
  )
  read('chrome', chrome === undefined ? undefined : versionName(chrome))
  print('== gboard subtypes\n')
  await adb(['shell', 'dumpsys', 'input_method'], (text) =>
    lines(text, /subtype|mCurrentSubtype|ja/i, 40),
  )
  print('== adb root\n')
  await adb(
    ['root'],
    (text) =>
      text.slice(
        0,
        text.indexOf('\n') === -1 ? text.length : text.indexOf('\n') + 1,
      ),
    true,
  )
}

function lines(text: string, pattern: RegExp, count: number) {
  const selected = text
    .split('\n')
    .filter((line) => pattern.test(line))
    .slice(0, count)
  return selected.length ? `${selected.join('\n')}\n` : ''
}

/** The `versionName` a package's `dumpsys package` lists first, or `undefined` when it lists none. */
export function versionName(dumpsys: string): string | undefined {
  return /versionName=(\S+)/.exec(dumpsys)?.[1]
}

/**
 * What the run ran on, from `readings` and, for an emulator of the `thumbjar` AVD, the system image its
 * `config.ini` names in the Android SDK. Another device has no image fields. `avds` and `sdk` default to the
 * directories `thumbjar setup android` uses.
 */
export function androidRanOn(
  readings: Readings,
  avds = avdHome(),
  sdk = androidSdk(process.platform),
): RanOn | undefined {
  const {release, sdk: api, fingerprint, model, gboard, chrome} = readings
  const config = join(avds, `${AVD}.avd`, 'config.ini')
  // An image that cannot be read costs its own two fields, not the device readings beside them.
  let ini: string | undefined
  try {
    ini =
      readings.avd === AVD && existsSync(config)
        ? readFileSync(config, 'utf8')
        : undefined
  } catch {}
  const sysdir =
    ini === undefined ? undefined : avdConfigValue(ini, 'image.sysdir.1')
  return parseRanOn({
    os:
      release === undefined
        ? api === undefined
          ? undefined
          : `Android API ${api}`
        : `Android ${release}${api === undefined ? '' : ` (API ${api})`}`,
    build: fingerprint,
    model,
    keyboard: gboard,
    browser: chrome,
    imageTag: ini === undefined ? undefined : avdConfigValue(ini, 'tag.id'),
    imageRevision: sysdir ? imageRevisionOf(join(sdk, sysdir)) : undefined,
  })
}

function imageRevisionOf(directory: string): string | undefined {
  try {
    return imageRevision(directory)
  } catch {
    return undefined
  }
}

/**
 * Writes `ran-on.json` from `readings`, or removes the one an earlier run left when there is nothing to write, so
 * `thumbjar run` never reads another run's. It never throws: recording what a run ran on never fails it.
 */
export function writeRanOn(out: string, readings: Readings): void {
  const file = join(out, RAN_ON_FILE)
  try {
    rmSync(file, {force: true})
    const ranOn = androidRanOn(readings)
    if (ranOn !== undefined) {
      writeFileSync(file, `${JSON.stringify(ranOn, null, 2)}\n`)
    }
  } catch {}
}
