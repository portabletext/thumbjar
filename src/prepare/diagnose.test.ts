import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, onTestFinished, test} from 'vitest'
import {androidRanOn, versionName} from './diagnose.ts'

// What a CI emulator of the `thumbjar` AVD printed to the diagnose reads, from a device run's log: the fingerprint,
// and the `dumpsys package` lines diagnose.txt keeps of Gboard and Chrome.
const FINGERPRINT =
  'google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.D1/13818094:user/release-keys'
const GBOARD = `    versionCode=163542536 minSdk=26 targetSdk=35
    versionName=15.1.08.726012951-preload-x86_64
`
const CHROME = `    versionName=133.0.6943.137
`

describe(versionName.name, () => {
  test("reads the package's version from `dumpsys package`", () => {
    expect({
      gboard: versionName(GBOARD),
      chrome: versionName(CHROME),
      missing: versionName('Unable to find package: com.android.chrome\n'),
    }).toEqual({
      gboard: '15.1.08.726012951-preload-x86_64',
      chrome: '133.0.6943.137',
      missing: undefined,
    })
  })
})

describe(androidRanOn.name, () => {
  const readings = {
    release: '16',
    sdk: '36',
    fingerprint: FINGERPRINT,
    model: 'sdk_gphone64_x86_64',
    gboard: '15.1.08.726012951-preload-x86_64',
    chrome: '133.0.6943.137',
  }

  test("adds the thumbjar AVD's system image tag and revision", () => {
    const {avds, sdk} = homes()
    expect(androidRanOn({...readings, avd: 'thumbjar'}, avds, sdk)).toEqual({
      os: 'Android 16 (API 36)',
      build: FINGERPRINT,
      model: 'sdk_gphone64_x86_64',
      keyboard: '15.1.08.726012951-preload-x86_64',
      browser: '133.0.6943.137',
      imageTag: 'google_apis_playstore',
      imageRevision: '7',
    })
  })

  test('leaves the image out for a device that is not the thumbjar AVD', () => {
    const {avds, sdk} = homes()
    expect(androidRanOn({...readings, avd: 'Pixel_9'}, avds, sdk)).toEqual({
      os: 'Android 16 (API 36)',
      build: FINGERPRINT,
      model: 'sdk_gphone64_x86_64',
      keyboard: '15.1.08.726012951-preload-x86_64',
      browser: '133.0.6943.137',
    })
  })

  test('keeps the device readings when config.ini cannot be read', () => {
    const {avds, sdk} = homes()
    // A directory where the file should be: it exists, and reading it fails.
    const config = join(avds, 'thumbjar.avd', 'config.ini')
    rmSync(config)
    mkdirSync(config)
    expect(androidRanOn({...readings, avd: 'thumbjar'}, avds, sdk)).toEqual({
      os: 'Android 16 (API 36)',
      build: FINGERPRINT,
      model: 'sdk_gphone64_x86_64',
      keyboard: '15.1.08.726012951-preload-x86_64',
      browser: '133.0.6943.137',
    })
  })

  test('keeps the device readings and the tag when source.properties cannot be read', () => {
    const {avds, sdk} = homes()
    const properties = join(
      sdk,
      'system-images/android-36/google_apis_playstore/x86_64/source.properties',
    )
    rmSync(properties)
    mkdirSync(properties)
    expect(androidRanOn({...readings, avd: 'thumbjar'}, avds, sdk)).toEqual({
      os: 'Android 16 (API 36)',
      build: FINGERPRINT,
      model: 'sdk_gphone64_x86_64',
      keyboard: '15.1.08.726012951-preload-x86_64',
      browser: '133.0.6943.137',
      imageTag: 'google_apis_playstore',
    })
  })

  test('leaves out each field whose read failed, and records nothing when every read did', () => {
    const {avds, sdk} = homes()
    expect({
      apiOnly: androidRanOn({sdk: '36'}, avds, sdk),
      none: androidRanOn({}, avds, sdk),
    }).toEqual({apiOnly: {os: 'Android API 36'}, none: undefined})
  })
})

/**
 * An AVD home holding the `thumbjar` AVD's `config.ini`, as avdmanager writes it, and an SDK holding the system
 * image it names, with the `source.properties` sdkmanager installs.
 */
function homes() {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-ran-on-'))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  const avds = join(directory, 'avd')
  const sdk = join(directory, 'sdk')
  mkdirSync(join(avds, 'thumbjar.avd'), {recursive: true})
  writeFileSync(
    join(avds, 'thumbjar.avd', 'config.ini'),
    [
      'AvdId=thumbjar',
      'PlayStore.enabled=true',
      'abi.type=x86_64',
      'hw.cpu.arch=x86_64',
      'hw.cpu.ncore=4',
      'hw.device.name=pixel_6',
      'hw.ramSize=4096',
      'image.sysdir.1=system-images/android-36/google_apis_playstore/x86_64/',
      'tag.display=Google Play',
      'tag.id=google_apis_playstore',
      'vm.heapSize=512',
      '',
    ].join('\n'),
  )
  const image = join(
    sdk,
    'system-images/android-36/google_apis_playstore/x86_64',
  )
  mkdirSync(image, {recursive: true})
  writeFileSync(
    join(image, 'source.properties'),
    [
      'Pkg.Desc=Google Play Intel x86_64 Atom System Image',
      'Pkg.Revision=7',
      'AndroidVersion.ApiLevel=36',
      'SystemImage.Abi=x86_64',
      'SystemImage.TagId=google_apis_playstore',
      'SystemImage.TagDisplay=Google Play',
      '',
    ].join('\n'),
  )
  writeFileSync(join(image, 'system.img'), '')
  return {avds, sdk}
}
