import {accessSync, constants, statSync} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter, join, resolve} from 'node:path'

const IN_SDK = {
  adb: ['platform-tools', 'adb'],
  emulator: ['emulator', 'emulator'],
} as const

/**
 * Finds `adb` or `emulator` the way `thumbjar setup android` finds the Android SDK: at `ANDROID_HOME`, else
 * `ANDROID_SDK_ROOT`, else `~/Library/Android/sdk` on macOS and `~/Android/Sdk` elsewhere. The SDK's own tool comes
 * first, then the one on PATH, as an absolute path. `inSdk` is where the SDK's would be, for the message when neither is there.
 */
export function androidTool(
  name: keyof typeof IN_SDK,
  platform: NodeJS.Platform,
): {path: string | undefined; inSdk: string} {
  const sdk =
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    (platform === 'darwin'
      ? join(homedir(), 'Library', 'Android', 'sdk')
      : join(homedir(), 'Android', 'Sdk'))
  const inSdk = resolve(sdk, ...IN_SDK[name])
  return {
    path: executable(inSdk) ? inSdk : onPath(name, process.env.PATH),
    inSdk,
  }
}

/** The executable `path` finds first for `name`, the one a child with that PATH runs. */
export function onPath(name: string, path: string | undefined) {
  return (
    (path ?? '')
      .split(delimiter)
      // An empty entry means the working directory, which thumbjar never runs a tool from.
      .filter((directory) => directory !== '')
      .map((directory) => resolve(directory, name))
      .find(executable)
  )
}

function executable(file: string) {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}
