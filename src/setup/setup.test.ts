import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, expect, test, vi} from 'vitest'
import {AVD, setup} from './setup.ts'

vi.setConfig({testTimeout: 30_000})

const PINNED = 'Pkg.Revision=37.2.12\nPkg.Path=emulator\nPkg.BuildId=16428233\n'
const IMAGE = 'system-images;android-36;google_apis_playstore;x86_64'
/** The `package.xml` that registers the pinned emulator with the SDK, as setup writes it. */
const REGISTERED =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ns2:repository xmlns:ns2="http://schemas.android.com/repository/android/common/02" xmlns:ns5="http://schemas.android.com/repository/android/generic/02"><localPackage path="emulator" obsolete="false"><type-details xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="ns5:genericDetailsType"/><revision><major>37</major><minor>2</minor><micro>12</micro></revision><display-name>Android Emulator</display-name></localPackage></ns2:repository>\n'

type Fixture = {
  /** The version `java -version` reports, or `false` for no `java` on PATH. */
  java?: string | false
  /** Which of the fake tools there are: sdkmanager and avdmanager in the SDK's command-line tools, adb and emulator on PATH. */
  tools?: ('sdkmanager' | 'avdmanager' | 'adb' | 'emulator')[]
  /** sdkmanager and avdmanager are on PATH outside the SDK, as Homebrew's are, instead of in it. */
  outside?: boolean
  /** The SDK already holds everything `thumbjar setup` installs. */
  installed?: boolean
  /** The `image.sysdir.1` of a `thumbjar` AVD that already exists. */
  avd?: string
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.unstubAllEnvs()
})

/**
 * Fake `java`, `adb` and `emulator` on PATH, `sdkmanager` and `avdmanager` in the SDK, an SDK at `ANDROID_HOME` and an AVD home at
 * `ANDROID_AVD_HOME`. Every call goes to `calls.log`. The fake `sdkmanager` writes the files each package it is given
 * installs, and the emulator an image depends on when the SDK has none, as the real one does. The fake `avdmanager`
 * writes the AVD with its stdin, and like the real one fails when the SDK's emulator has no `package.xml`.
 */
function fixture(given: Fixture = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-setup-')))
  const bin = join(directory, 'bin')
  const sdk = join(directory, 'sdk')
  const avds = join(directory, 'avd')
  const calls = join(directory, 'calls.log')
  mkdirSync(bin)
  mkdirSync(sdk)
  mkdirSync(avds)
  writeFileSync(calls, '')
  const sdkTools = given.outside
    ? bin
    : join(sdk, 'cmdline-tools', 'latest', 'bin')
  mkdirSync(sdkTools, {recursive: true})
  const tool = (name: string, body: string, directory = bin) => {
    writeFileSync(
      join(directory, name),
      `#!${process.execPath}
const fs=require('node:fs')
const path=require('node:path')
const args=process.argv.slice(2)
const sdk=${JSON.stringify(sdk)}
const log=(line)=>fs.appendFileSync(${JSON.stringify(calls)},line+'\\n')
const put=(file,content)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,content)}
${body}
`,
    )
    chmodSync(join(directory, name), 0o755)
  }
  if (given.java !== false) {
    tool(
      'java',
      `log('java '+args.join(' '))
console.error('openjdk version "${given.java ?? '21.0.5'}" 2024-10-15')`,
    )
  }
  const tools = given.tools ?? ['sdkmanager', 'avdmanager', 'adb', 'emulator']
  if (tools.includes('sdkmanager')) {
    tool(
      'sdkmanager',
      `log('sdkmanager '+args.join(' '))
for(const p of args.filter(a=>!a.startsWith('--'))){
  if(p==='platform-tools')put(path.join(sdk,'platform-tools','adb'),'adb')
  else if(p.startsWith('system-images;')){
    put(path.join(sdk,...p.split(';'),'system.img'),'image')
    if(!fs.existsSync(path.join(sdk,'emulator'))){put(path.join(sdk,'emulator','source.properties'),'Pkg.Revision=37.4.2\\nPkg.BuildId=16982698\\n');put(path.join(sdk,'emulator','package.xml'),'<emulator 37.4.2/>')}
  }
}
console.log('done')`,
      sdkTools,
    )
  }
  if (tools.includes('avdmanager')) {
    tool(
      'avdmanager',
      `const input=fs.readFileSync(0,'utf8')
log('avdmanager '+args.join(' ')+' < '+JSON.stringify(input))
if(!fs.existsSync(path.join(sdk,'emulator','package.xml'))){console.error('Error: "emulator" package must be installed!');process.exit(1)}
const avd=path.join(process.env.ANDROID_AVD_HOME,args[args.indexOf('--name')+1])
const image=args[args.indexOf('--package')+1].split(';').join('/')+'/'
put(avd+'.ini','path='+avd+'.avd\\n')
put(path.join(avd+'.avd','config.ini'),'hw.cpu.ncore=2\\nimage.sysdir.1='+image+'\\nhw.ramSize=2048\\nvm.heapSize=228\\nhw.lcd.width=1080\\n')`,
      sdkTools,
    )
  }
  if (tools.includes('adb')) {
    tool('adb', `log('adb '+args.join(' '))`)
  }
  if (tools.includes('emulator')) {
    tool('emulator', `log('emulator '+args.join(' '))`)
  }
  if (given.installed) {
    mkdirSync(join(sdk, 'platform-tools'))
    writeFileSync(join(sdk, 'platform-tools', 'adb'), 'adb')
    mkdirSync(join(sdk, ...IMAGE.split(';')), {recursive: true})
    writeFileSync(join(sdk, ...IMAGE.split(';'), 'system.img'), 'image')
    mkdirSync(join(sdk, 'emulator'))
    writeFileSync(join(sdk, 'emulator', 'source.properties'), PINNED)
    writeFileSync(join(sdk, 'emulator', 'package.xml'), REGISTERED)
  }
  if (given.avd !== undefined) {
    mkdirSync(join(avds, `${AVD}.avd`))
    writeFileSync(
      join(avds, `${AVD}.ini`),
      `path=${join(avds, `${AVD}.avd`)}\n`,
    )
    writeFileSync(
      join(avds, `${AVD}.avd`, 'config.ini'),
      `image.sysdir.1=${given.avd}\nhw.ramSize=4096\n`,
    )
  }
  vi.stubEnv('PATH', bin)
  vi.stubEnv('ANDROID_HOME', sdk)
  vi.stubEnv('ANDROID_SDK_ROOT', undefined)
  vi.stubEnv('ANDROID_AVD_HOME', avds)
  vi.stubEnv('JAVA_HOME', undefined)
  cleanups.push(() => rmSync(directory, {recursive: true, force: true}))

  const stdout: string[] = []
  const stderr: string[] = []
  const run = (
    options: {api?: string; platform?: NodeJS.Platform; arch?: string} = {},
  ) =>
    setup(
      {api: options.api ?? '36'},
      {
        platform: options.platform ?? 'linux',
        arch: options.arch ?? 'x64',
        installEmulator: ({sdk: root, pinned}) => {
          writeFileSync(
            calls,
            `install-emulator ${pinned.build} ${pinned.url}\n`,
            {flag: 'a'},
          )
          rmSync(join(root, 'emulator'), {recursive: true, force: true})
          mkdirSync(join(root, 'emulator'))
          writeFileSync(join(root, 'emulator', 'source.properties'), PINNED)
          return Promise.resolve()
        },
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      },
    )
  return {
    sdk,
    avds,
    run,
    stdout: () => stdout.splice(0).join(''),
    stderr: () => stderr.splice(0).join(''),
    calls: () => {
      const lines = readFileSync(calls, 'utf8').trimEnd().split('\n')
      writeFileSync(calls, '')
      return lines.filter((line) => line !== '')
    },
    config: () => readFileSync(join(avds, `${AVD}.avd`, 'config.ini'), 'utf8'),
  }
}

test('the AVD is `thumbjar`', () => {
  expect(AVD).toEqual('thumbjar')
})

test('with everything present it prints a ✓ for each item and installs nothing', async () => {
  const f = fixture({
    installed: true,
    avd: 'system-images/android-36/google_apis_playstore/x86_64/',
  })

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual(['java -version'])
  expect(f.stdout()).toEqual(
    [
      '✓ Java 21',
      `✓ sdkmanager ${f.sdk}/cmdline-tools/latest/bin/sdkmanager`,
      `✓ avdmanager ${f.sdk}/cmdline-tools/latest/bin/avdmanager`,
      '✓ platform-tools',
      `✓ ${IMAGE}`,
      '✓ emulator 37.2.12 (build 16428233)',
      `✓ AVD thumbjar (${IMAGE})`,
      `✓ adb ${process.env.PATH}/adb`,
      `✓ emulator ${process.env.PATH}/emulator`,
      '',
    ].join('\n'),
  )
  expect(f.stderr()).toEqual('')
})

test('with everything missing it installs the packages, then the pinned emulator, then creates the AVD, and a second run changes nothing', async () => {
  const f = fixture()
  const bin = process.env.PATH!

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    `sdkmanager --sdk_root=${f.sdk} platform-tools ${IMAGE}`,
    'install-emulator 16428233 https://dl.google.com/android/repository/emulator-linux_x64-16428233.zip',
    `avdmanager create avd --name thumbjar --package ${IMAGE} --device pixel_6 < "no\\n"`,
  ])
  expect(f.stdout()).toEqual(
    [
      '✓ Java 21',
      `✓ sdkmanager ${f.sdk}/cmdline-tools/latest/bin/sdkmanager`,
      `✓ avdmanager ${f.sdk}/cmdline-tools/latest/bin/avdmanager`,
      `Installing platform-tools and ${IMAGE} with sdkmanager`,
      'done',
      '✓ platform-tools',
      `✓ ${IMAGE}`,
      'Installing emulator 37.2.12 (build 16428233) in place of build 16982698',
      '✓ emulator 37.2.12 (build 16428233)',
      'Creating AVD thumbjar: pixel_6, 4096 MB RAM, 4 cores',
      `✓ AVD thumbjar (${IMAGE})`,
      `✓ adb ${bin}/adb`,
      `✓ emulator ${bin}/emulator`,
      '',
    ].join('\n'),
  )
  expect(f.config()).toEqual(
    [
      `image.sysdir.1=system-images/android-36/google_apis_playstore/x86_64/`,
      'hw.lcd.width=1080',
      'hw.ramSize=4096',
      'hw.cpu.ncore=4',
      'vm.heapSize=512',
      '',
    ].join('\n'),
  )
  expect(readFileSync(join(f.sdk, 'emulator', 'package.xml'), 'utf8')).toEqual(
    REGISTERED,
  )
  const config = f.config()

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual(['java -version'])
  expect(f.stdout()).toEqual(
    [
      '✓ Java 21',
      `✓ sdkmanager ${f.sdk}/cmdline-tools/latest/bin/sdkmanager`,
      `✓ avdmanager ${f.sdk}/cmdline-tools/latest/bin/avdmanager`,
      '✓ platform-tools',
      `✓ ${IMAGE}`,
      '✓ emulator 37.2.12 (build 16428233)',
      `✓ AVD thumbjar (${IMAGE})`,
      `✓ adb ${bin}/adb`,
      `✓ emulator ${bin}/emulator`,
      '',
    ].join('\n'),
  )
  expect(f.config()).toEqual(config)
  expect(f.stderr()).toEqual('')
})

test('registers a pinned emulator already in place that has no package.xml and creates a deleted AVD on it', async () => {
  const f = fixture({installed: true})
  rmSync(join(f.sdk, 'emulator', 'package.xml'))

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    `avdmanager create avd --name thumbjar --package ${IMAGE} --device pixel_6 < "no\\n"`,
  ])
  expect(f.stdout()).toContain(
    '✓ emulator 37.2.12 (build 16428233)\nCreating AVD thumbjar: pixel_6, 4096 MB RAM, 4 cores\n',
  )
  expect(readFileSync(join(f.sdk, 'emulator', 'package.xml'), 'utf8')).toEqual(
    REGISTERED,
  )
  expect(f.stderr()).toEqual('')
})

test('leaves the package.xml of a pinned emulator already registered as it is', async () => {
  const f = fixture({installed: true})
  writeFileSync(join(f.sdk, 'emulator', 'package.xml'), '<registered/>')

  expect(await f.run()).toEqual(0)
  expect(readFileSync(join(f.sdk, 'emulator', 'package.xml'), 'utf8')).toEqual(
    '<registered/>',
  )
})

test('installs the arm64-v8a image and the macOS arm64 emulator on a Mac', async () => {
  const f = fixture()

  expect(await f.run({platform: 'darwin', arch: 'arm64'})).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    `sdkmanager --sdk_root=${f.sdk} platform-tools system-images;android-36;google_apis_playstore;arm64-v8a`,
    'install-emulator 16428233 https://dl.google.com/android/repository/emulator-darwin_aarch64-16428233.zip',
    'avdmanager create avd --name thumbjar --package system-images;android-36;google_apis_playstore;arm64-v8a --device pixel_6 < "no\\n"',
  ])
})

test('--api picks the image and the AVD is created on it', async () => {
  const f = fixture({installed: true})

  expect(await f.run({api: '35'})).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    `sdkmanager --sdk_root=${f.sdk} system-images;android-35;google_apis_playstore;x86_64`,
    'avdmanager create avd --name thumbjar --package system-images;android-35;google_apis_playstore;x86_64 --device pixel_6 < "no\\n"',
  ])
  expect(f.config()).toContain(
    'image.sysdir.1=system-images/android-35/google_apis_playstore/x86_64/\n',
  )
})

test('leaves a thumbjar AVD on another image alone and fails, saying how to replace it', async () => {
  const f = fixture({
    installed: true,
    avd: 'system-images/android-35/google_apis_playstore/x86_64/',
  })

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual(['java -version'])
  expect(f.stderr()).toEqual(
    [
      `✗ AVD thumbjar is on system-images/android-35/google_apis_playstore/x86_64/, not ${IMAGE}.`,
      '  Delete it and run thumbjar setup again:',
      '    avdmanager delete avd --name thumbjar',
      '',
    ].join('\n'),
  )
  expect(f.config()).toEqual(
    'image.sysdir.1=system-images/android-35/google_apis_playstore/x86_64/\nhw.ramSize=4096\n',
  )
})

test('fails before installing anything when Java is older than 17', async () => {
  const f = fixture({java: '11.0.25'})

  expect(await f.run({platform: 'darwin', arch: 'arm64'})).toEqual(1)
  expect(f.calls()).toEqual(['java -version'])
  expect(f.stderr()).toEqual(
    [
      '✗ Java 11 is too old: sdkmanager and avdmanager need Java 17 or later. Install it with:',
      '    brew install --cask temurin@21',
      '  Then open a new terminal so java is on PATH.',
      '',
    ].join('\n'),
  )
  expect(existsSync(join(f.sdk, 'platform-tools'))).toEqual(false)
})

test('reads a Java 8 version as 8', async () => {
  const f = fixture({java: '1.8.0_392'})

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      '✗ Java 8 is too old: sdkmanager and avdmanager need Java 17 or later. Install it with:',
      '    sudo apt install openjdk-21-jdk-headless',
      '  Then open a new terminal so java is on PATH.',
      '',
    ].join('\n'),
  )
})

test('lists every missing tool with the command that installs it and installs nothing', async () => {
  const f = fixture({java: false, tools: []})

  expect(await f.run({platform: 'darwin', arch: 'arm64'})).toEqual(1)
  expect(f.calls()).toEqual([])
  expect(f.stdout()).toEqual('')
  expect(f.stderr()).toEqual(
    [
      '✗ Java 17 or later is missing (sdkmanager and avdmanager need it). Install it with:',
      '    brew install --cask temurin@21',
      '  Then open a new terminal so java is on PATH.',
      `✗ The Android SDK command-line tools (sdkmanager, avdmanager) are missing from ${f.sdk}/cmdline-tools/latest/bin and PATH. Install them with:`,
      '    brew install --cask android-commandlinetools',
      '    export ANDROID_HOME="$(brew --prefix)/share/android-commandlinetools"',
      `  or in Android Studio: Settings > Languages & Frameworks > Android SDK > SDK Tools > tick "Android SDK Command-line Tools (latest)" (SDK location ${f.sdk}).`,
      '',
    ].join('\n'),
  )
})

test('installs everything, then fails when adb is still not on PATH, saying how to put the SDK tools on it', async () => {
  const f = fixture({tools: ['sdkmanager', 'avdmanager', 'emulator']})

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toHaveLength(4)
  expect(f.stderr()).toEqual(
    [
      `✗ adb is not on PATH. thumbjar run calls adb and emulator by name, so put the SDK's tools on PATH, for example in your shell profile:`,
      `    export PATH="${f.sdk}/platform-tools:$PATH"`,
      '',
    ].join('\n'),
  )
  expect(existsSync(join(f.avds, 'thumbjar.ini'))).toEqual(true)
})

test('fails when emulator is not on PATH though adb is, saying how to put the SDK emulator directory on it', async () => {
  const f = fixture({
    tools: ['sdkmanager', 'avdmanager', 'adb'],
    installed: true,
    avd: 'system-images/android-36/google_apis_playstore/x86_64/',
  })

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      `✗ emulator is not on PATH. thumbjar run calls adb and emulator by name, so put the SDK's tools on PATH, for example in your shell profile:`,
      `    export PATH="${f.sdk}/emulator:$PATH"`,
      '',
    ].join('\n'),
  )
})

test('with sdkmanager and avdmanager outside the SDK it installs nothing and says how to get the SDK its own', async () => {
  const f = fixture({outside: true})

  expect(await f.run({platform: 'darwin', arch: 'arm64'})).toEqual(1)
  expect(f.calls()).toEqual(['java -version'])
  expect(f.stderr()).toEqual(
    [
      `✗ The sdkmanager and avdmanager on PATH, in ${process.env.PATH}, are not in the Android SDK at ${f.sdk}, and avdmanager finds system images only in its own SDK. Install the SDK's own command-line tools with:`,
      '    brew install --cask android-commandlinetools',
      '    export ANDROID_HOME="$(brew --prefix)/share/android-commandlinetools"',
      `  or in Android Studio: Settings > Languages & Frameworks > Android SDK > SDK Tools > tick "Android SDK Command-line Tools (latest)" (SDK location ${f.sdk}).`,
      '',
    ].join('\n'),
  )
  expect(existsSync(join(f.sdk, 'platform-tools'))).toEqual(false)
})

test('takes sdkmanager and avdmanager from PATH when they are links into the SDK', async () => {
  const f = fixture({installed: true})
  const bin = process.env.PATH!
  mkdirSync(join(f.sdk, 'cmdline-tools', '13.0', 'bin'), {recursive: true})
  for (const name of ['sdkmanager', 'avdmanager']) {
    renameSync(
      join(f.sdk, 'cmdline-tools', 'latest', 'bin', name),
      join(f.sdk, 'cmdline-tools', '13.0', 'bin', name),
    )
    symlinkSync(
      join(f.sdk, 'cmdline-tools', '13.0', 'bin', name),
      join(bin, name),
    )
  }

  expect(await f.run()).toEqual(0)
  expect(f.stdout()).toContain(`✓ avdmanager ${bin}/avdmanager\n`)
})

test('on Linux it says where to unpack the command-line tools', async () => {
  const f = fixture({tools: ['adb']})

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      `✗ The Android SDK command-line tools (sdkmanager, avdmanager) are missing from ${f.sdk}/cmdline-tools/latest/bin and PATH. Install them with:`,
      '    Download "Command line tools only" for Linux from https://developer.android.com/studio#command-line-tools-only',
      `    and unzip it so that ${f.sdk}/cmdline-tools/latest/bin/sdkmanager exists.`,
      '',
    ].join('\n'),
  )
})

test('fails on a host other than macOS arm64 and Linux x86_64 before checking anything', async () => {
  const f = fixture()

  expect([
    await f.run({platform: 'darwin', arch: 'x64'}),
    await f.run({platform: 'linux', arch: 'arm64'}),
    await f.run({platform: 'win32', arch: 'x64'}),
  ]).toEqual([1, 1, 1])
  expect(f.calls()).toEqual([])
  expect(f.stderr()).toEqual(
    [
      '✗ thumbjar setup supports macOS on Apple Silicon (arm64) and Linux x86_64, not darwin x64.',
      '✗ thumbjar setup supports macOS on Apple Silicon (arm64) and Linux x86_64, not linux arm64.',
      '✗ thumbjar setup supports macOS on Apple Silicon (arm64) and Linux x86_64, not win32 x64.',
      '',
    ].join('\n'),
  )
})

test('fails when sdkmanager finishes without installing a package', async () => {
  const f = fixture({installed: true})
  rmSync(join(f.sdk, 'platform-tools'), {recursive: true})
  writeFileSync(
    join(f.sdk, 'cmdline-tools', 'latest', 'bin', 'sdkmanager'),
    `#!${process.execPath}\nconsole.error('Failed to find package')\nprocess.exit(1)\n`,
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      'Failed to find package',
      `✗ sdkmanager exited with 1, and ${f.sdk} still lacks platform-tools. Its output above says why.`,
      '',
    ].join('\n'),
  )
})
