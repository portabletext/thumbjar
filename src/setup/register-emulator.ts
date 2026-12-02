// Registers the pinned emulator with the SDK. Its archive unpacks `source.properties` but no `package.xml`, and
// `sdkmanager` and `avdmanager` see only packages with a `package.xml`: without one, `avdmanager create avd` fails
// with `"emulator" package must be installed!`. The Android action leaves it out on purpose, so its runner's
// `sdkmanager --install emulator` cannot replace the pin there.

import {existsSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

/**
 * Writes `$sdk/emulator/package.xml` for emulator `version` (`major.minor.micro`) unless the emulator has one. It
 * names the pinned version, so `sdkmanager --list_installed` reports the emulator that is there.
 */
export function registerEmulator(sdk: string, version: string): void {
  const file = join(sdk, 'emulator', 'package.xml')
  if (existsSync(file)) {
    return
  }
  const [major, minor, micro] = version.split('.')
  writeFileSync(
    file,
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<ns2:repository xmlns:ns2="http://schemas.android.com/repository/android/common/02" xmlns:ns5="http://schemas.android.com/repository/android/generic/02">' +
      '<localPackage path="emulator" obsolete="false">' +
      '<type-details xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="ns5:genericDetailsType"/>' +
      `<revision><major>${major}</major><minor>${minor}</minor><micro>${micro}</micro></revision>` +
      '<display-name>Android Emulator</display-name>' +
      '</localPackage></ns2:repository>\n',
  )
}
