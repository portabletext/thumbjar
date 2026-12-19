import {existsSync, lstatSync} from 'node:fs'
import {machine} from 'node:os'
import {basename, join} from 'node:path'
import {
  COMMAND_KILL_SECONDS,
  COMMAND_READ_SECONDS,
} from '../../device/budget.ts'
import type {execute} from '../../process.ts'
import pin from '../../setup/appium-pin.json' with {type: 'json'}
import {appiumHome, installedVersion} from './appium.ts'

function bounds(signal?: AbortSignal) {
  return {
    seconds: COMMAND_READ_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    ...(signal ? {signal} : {}),
  }
}

export async function wdaTarget(run: typeof execute, signal?: AbortSignal) {
  const modules = join(appiumHome(), 'node_modules')
  const nested = join(
    modules,
    pin.driver.package,
    'node_modules/appium-webdriveragent',
  )
  const version = installedVersion(
    existsSync(nested) ? nested : join(modules, 'appium-webdriveragent'),
  )
  const hardware = await run(
    'sysctl',
    ['-n', 'hw.optional.arm64'],
    bounds(signal),
  )
  const arch =
    hardware.status === 0 && hardware.stdout.trim() === '1'
      ? 'arm64'
      : machine()
  if (arch !== 'x86_64' && arch !== 'arm64') {
    throw new Error(`unsupported simulator architecture ${arch}`)
  }
  if (
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)
  ) {
    throw new Error(
      `cannot read the installed appium-webdriveragent version under ${modules} (${arch})`,
    )
  }
  const directory = join(appiumHome(), '..', 'wda', `${version}-${arch}`)
  return {version, arch, directory}
}

export async function validatedRunner(
  run: typeof execute,
  directory: string,
  arch: string,
  signal?: AbortSignal,
) {
  const app = join(directory, 'WebDriverAgentRunner-Runner.app')
  const plist = join(app, 'Info.plist')
  if (!existsSync(plist)) {
    throw new Error(`no prepared runner at ${app}`)
  }
  const read = async (command: string, args: string[]) => {
    const result = await run(command, args, bounds(signal))
    if (result.status !== 0) {
      throw new Error(
        `${command} ${args.join(' ')} failed: ${result.stderr.trim() || result.status}`,
      )
    }
    return result.stdout.trim()
  }
  const field = (key: string) =>
    read('plutil', ['-extract', key, 'raw', '-o', '-', plist])
  const id = await field('CFBundleIdentifier')
  if (id !== 'com.facebook.WebDriverAgentRunner.xctrunner') {
    throw new Error(`unexpected bundle identifier ${id} in ${app}`)
  }
  const name = await field('CFBundleExecutable')
  if (basename(name) !== name) {
    throw new Error(`invalid executable name ${name} in ${app}`)
  }
  const executable = join(app, name)
  const plugin = join(
    app,
    'PlugIns/WebDriverAgentRunner.xctest/WebDriverAgentRunner',
  )
  for (const path of [executable, plugin]) {
    const file = lstatSync(path, {throwIfNoEntry: false})
    if (!file?.isFile() || !file.size || !(file.mode & 0o111)) {
      throw new Error(`missing or invalid executable ${path}`)
    }
    const slices = await read('xcrun', ['lipo', '-archs', path])
    if (!slices.split(/\s+/).includes(arch)) {
      throw new Error(
        `expected architecture ${arch} in ${path}, found ${slices}`,
      )
    }
    const build = await read('xcrun', [
      'vtool',
      '-arch',
      arch,
      '-show-build',
      path,
    ])
    if (!/^\s*platform\s+IOSSIMULATOR\s*$/m.test(build)) {
      throw new Error(`expected iOS simulator platform for ${arch} in ${path}`)
    }
  }
  return app
}
