import {createHash} from 'node:crypto'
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
import {hangingLauncher} from '../process.test-support.ts'
import {TIMED_STAGES_SECONDS} from './install-system-image.ts'
import type {KvmAccess} from './kvm.ts'
import {AVD, SETUP_WORST_SECONDS, setup} from './setup.ts'

vi.setConfig({testTimeout: 30_000})

const PINNED = 'Pkg.Revision=37.2.12\nPkg.Path=emulator\nPkg.BuildId=16428233\n'
const IMAGE = 'system-images;android-36;google_apis_playstore;x86_64'
const IMAGE_LABEL = `${IMAGE} (revision 7)`

vi.mock(import('./install-system-image.ts'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    systemImagePin(api, host) {
      const pin = actual.systemImagePin(api, host)
      if (pin === undefined) {
        return undefined
      }
      const body = `${pin.abi} ${pin.revision}`
      return {
        ...pin,
        size: body.length,
        sha256: createHash('sha256').update(body).digest('hex'),
      }
    },
  }
})

const JAR = '/project/node_modules/.cache/thumbjar/u2.jar'
/** The `package.xml` that registers the pinned emulator with the SDK, as setup writes it. */
const REGISTERED =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ns2:repository xmlns:ns2="http://schemas.android.com/repository/android/common/02" xmlns:ns5="http://schemas.android.com/repository/android/generic/02"><localPackage path="emulator" obsolete="false"><type-details xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="ns5:genericDetailsType"/><revision><major>37</major><minor>2</minor><micro>12</micro></revision><display-name>Android Emulator</display-name></localPackage></ns2:repository>\n'

type Fixture = {
  /** The version `java -version` reports, or `false` for no `java` on PATH. */
  java?: string | false
  /** Which of the fake tools there are: sdkmanager and avdmanager in the SDK's command-line tools, unzip on PATH. */
  tools?: ('sdkmanager' | 'avdmanager' | 'unzip')[]
  /** sdkmanager and avdmanager are on PATH outside the SDK, as Homebrew's are, instead of in it. */
  outside?: boolean
  /** The SDK already holds everything `thumbjar setup` installs. */
  installed?: boolean
  imageLicence?: boolean
  acceptImageLicence?: boolean
  /** The `image.sysdir.1` of a `thumbjar` AVD that already exists. */
  avd?: string
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/**
 * Fake `java` and `unzip` on PATH, `sdkmanager` and `avdmanager` in the SDK, an SDK at `ANDROID_HOME`, and a home
 * directory with `XDG_CONFIG_HOME` set and no `ANDROID_AVD_HOME`, as on GitHub's ubuntu-24.04 runner, so the AVDs
 * the emulator reads are in `~/.android/avd`. Every call goes to `calls.log`. The fake `sdkmanager` installs
 * platform-tools, fake fetch and unzip provide the system image, and fake `avdmanager` requires both SDK packages.
 */
function fixture(given: Fixture = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-setup-')))
  const bin = join(directory, 'bin')
  const sdk = join(directory, 'sdk')
  const home = join(directory, 'home')
  const avds = join(home, '.android', 'avd')
  const calls = join(directory, 'calls.log')
  mkdirSync(bin)
  mkdirSync(sdk)
  mkdirSync(home)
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
  const tools = given.tools ?? ['sdkmanager', 'avdmanager', 'unzip']
  mkdirSync(join(sdk, 'licenses'), {recursive: true})
  writeFileSync(join(sdk, 'licenses', 'android-sdk-license'), 'accepted')
  if (given.imageLicence !== false) {
    writeFileSync(
      join(sdk, 'licenses', 'android-sdk-arm-dbt-license'),
      'accepted',
    )
  }
  if (tools.includes('sdkmanager')) {
    tool(
      'sdkmanager',
      `log('sdkmanager '+args.join(' '))
if(args[1]==='--licenses'){
  if(${given.acceptImageLicence === true})put(path.join(sdk,'licenses','android-sdk-arm-dbt-license'),'accepted')
  process.exit(0)
}
if(args[1]!=='platform-tools'||args.length!==2)process.exit(1)
if(!fs.existsSync(path.join(sdk,'licenses','android-sdk-license')))process.exit(1)
put(path.join(sdk,'platform-tools','adb'),'adb')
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
// Where cmdline-tools' AndroidLocations puts AVDs: ANDROID_AVD_HOME only when that directory exists, else avd in
// ANDROID_USER_HOME, else in .android under XDG_CONFIG_HOME, else under HOME.
const isDirectory=(d)=>{try{return fs.statSync(d).isDirectory()}catch{return false}}
const given=process.env.ANDROID_AVD_HOME
const home=given&&isDirectory(given)?given:path.join(process.env.ANDROID_USER_HOME||path.join(process.env.XDG_CONFIG_HOME||process.env.HOME,'.android'),'avd')
const avd=path.join(home,args[args.indexOf('--name')+1])
const pkg=args[args.indexOf('--package')+1]
const image=pkg.split(';').join('/')+'/'
const metadata=fs.readFileSync(path.join(sdk,image,'package.xml'),'utf8')
if(!metadata.includes('path="'+pkg+'"')||!metadata.includes('sysImgDetailsType'))process.exit(1)
put(avd+'.ini','path='+avd+'.avd\\n')
put(path.join(avd+'.avd','config.ini'),'hw.cpu.ncore=2\\nimage.sysdir.1='+image+'\\nhw.ramSize=2048\\nvm.heapSize=228\\nhw.lcd.width=1080\\n')`,
      sdkTools,
    )
  }
  if (tools.includes('unzip')) {
    tool(
      'unzip',
      `const [abi, revision]=fs.readFileSync(args[1],'utf8').split(' ')
log('unzip '+abi+' revision '+revision)
const image=path.join(args[3],abi)
put(path.join(image,'source.properties'),'Pkg.Revision='+revision+'\\n')
put(path.join(image,'system.img'),'image')
`,
    )
  }
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const image = /(arm64-v8a|x86_64)-\d+_r(\d+)\.zip$/.exec(url)
      if (!image) {
        throw new Error(`Unexpected archive ${url}`)
      }
      return Promise.resolve(new Response(`${image[1]} ${Number(image[2])}`))
    }),
  )
  if (given.installed) {
    mkdirSync(join(sdk, 'platform-tools'))
    writeFileSync(join(sdk, 'platform-tools', 'adb'), 'adb')
    mkdirSync(join(sdk, ...IMAGE.split(';')), {recursive: true})
    writeFileSync(join(sdk, ...IMAGE.split(';'), 'system.img'), 'image')
    writeFileSync(
      join(sdk, ...IMAGE.split(';'), 'source.properties'),
      'Pkg.Revision=7\n',
    )
    mkdirSync(join(sdk, 'emulator'))
    writeFileSync(join(sdk, 'emulator', 'source.properties'), PINNED)
    writeFileSync(join(sdk, 'emulator', 'package.xml'), REGISTERED)
  }
  if (given.avd !== undefined) {
    mkdirSync(join(avds, `${AVD}.avd`), {recursive: true})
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
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  vi.stubEnv('ANDROID_AVD_HOME', undefined)
  vi.stubEnv('ANDROID_USER_HOME', undefined)
  vi.stubEnv('JAVA_HOME', undefined)
  cleanups.push(() => rmSync(directory, {recursive: true, force: true}))

  const stdout: string[] = []
  const stderr: string[] = []
  /** What /dev/kvm answers in turn, then `usable`. */
  const kvmAccess: KvmAccess[] = []
  /** What each fetch of the jar gives in turn, then the jar already in place. */
  const jar: ({path: string; downloaded: boolean} | Error)[] = []
  const run = (
    options: {
      api?: string
      platform?: NodeJS.Platform
      arch?: string
      sdkmanagerSeconds?: number
      avdmanagerSeconds?: number
      withKvm?: boolean
    } = {},
  ) =>
    setup(
      {api: options.api ?? '36', withKvm: options.withKvm ?? false},
      {
        kvmAccess: () => kvmAccess.shift() ?? 'usable',
        sudo: (args) => {
          writeFileSync(calls, `sudo ${args.join(' ')}\n`, {flag: 'a'})
          return Promise.resolve({status: 0, stderr: ''})
        },
        jar: () => {
          writeFileSync(calls, 'jar\n', {flag: 'a'})
          const next = jar.shift() ?? {path: JAR, downloaded: false}
          return next instanceof Error
            ? Promise.reject(next)
            : Promise.resolve(next)
        },
        jarRetrySeconds: 0,
        imageRetrySeconds: 0,
        platform: options.platform ?? 'linux',
        arch: options.arch ?? 'x64',
        ...(options.sdkmanagerSeconds === undefined
          ? {}
          : {sdkmanagerSeconds: options.sdkmanagerSeconds}),
        ...(options.avdmanagerSeconds === undefined
          ? {}
          : {avdmanagerSeconds: options.avdmanagerSeconds}),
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
    home,
    avds,
    run,
    kvmAccess,
    jar,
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
  expect(f.calls()).toEqual(['java -version', 'jar'])
  expect(f.stdout()).toEqual(
    [
      '✓ Java 21',
      `✓ sdkmanager ${f.sdk}/cmdline-tools/latest/bin/sdkmanager`,
      `✓ avdmanager ${f.sdk}/cmdline-tools/latest/bin/avdmanager`,
      '✓ /dev/kvm',
      '✓ platform-tools',
      '✓ emulator 37.2.12 (build 16428233)',
      `✓ ${IMAGE_LABEL}`,
      `✓ AVD thumbjar (${IMAGE})`,
      `✓ uiautomator2 server jar ${JAR}`,
      '',
    ].join('\n'),
  )
  expect(f.stderr()).toEqual('')
})

test('with everything missing it installs the packages, then the pinned emulator, then creates the AVD, and a second run changes nothing', async () => {
  const f = fixture()

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    `sdkmanager --sdk_root=${f.sdk} platform-tools`,
    'install-emulator 16428233 https://dl.google.com/android/repository/emulator-linux_x64-16428233.zip',
    'unzip x86_64 revision 7',
    `avdmanager create avd --name thumbjar --package ${IMAGE} --device pixel_6 < "no\\n"`,
    'jar',
  ])
  expect(f.stdout()).toEqual(
    [
      '✓ Java 21',
      `✓ sdkmanager ${f.sdk}/cmdline-tools/latest/bin/sdkmanager`,
      `✓ avdmanager ${f.sdk}/cmdline-tools/latest/bin/avdmanager`,
      '✓ /dev/kvm',
      'Installing platform-tools with sdkmanager',
      'done',
      '✓ platform-tools',
      'Installing emulator 37.2.12 (build 16428233)',
      '✓ emulator 37.2.12 (build 16428233)',
      `Installing ${IMAGE_LABEL}`,
      `✓ ${IMAGE_LABEL}`,
      'Creating AVD thumbjar: pixel_6, 4096 MB RAM, 4 cores',
      `✓ AVD thumbjar (${IMAGE})`,
      `✓ uiautomator2 server jar ${JAR}`,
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
  expect(f.calls()).toEqual(['java -version', 'jar'])
  expect(f.stdout()).toEqual(
    [
      '✓ Java 21',
      `✓ sdkmanager ${f.sdk}/cmdline-tools/latest/bin/sdkmanager`,
      `✓ avdmanager ${f.sdk}/cmdline-tools/latest/bin/avdmanager`,
      '✓ /dev/kvm',
      '✓ platform-tools',
      '✓ emulator 37.2.12 (build 16428233)',
      `✓ ${IMAGE_LABEL}`,
      `✓ AVD thumbjar (${IMAGE})`,
      `✓ uiautomator2 server jar ${JAR}`,
      '',
    ].join('\n'),
  )
  expect(f.config()).toEqual(config)
  expect(f.stderr()).toEqual('')
})

test('creates the AVD in ~/.android/avd, where the emulator looks, though XDG_CONFIG_HOME would lead avdmanager elsewhere', async () => {
  const f = fixture({installed: true})

  expect(await f.run()).toEqual(0)
  expect({
    created: existsSync(join(f.avds, `${AVD}.avd`, 'config.ini')),
    elsewhere: existsSync(join(f.home, '.config', '.android')),
    stderr: f.stderr(),
  }).toEqual({created: true, elsewhere: false, stderr: ''})
})

test('creates the AVD in the ANDROID_AVD_HOME it is given, making that directory when it does not exist yet', async () => {
  const f = fixture({installed: true})
  const given = join(f.home, 'avds', 'here')
  vi.stubEnv('ANDROID_AVD_HOME', given)

  expect(await f.run()).toEqual(0)
  expect({
    created: existsSync(join(given, `${AVD}.avd`, 'config.ini')),
    elsewhere: existsSync(join(f.home, '.config', '.android')),
  }).toEqual({created: true, elsewhere: false})
})

test('creates the AVD in avd under ANDROID_USER_HOME when that is set', async () => {
  const f = fixture({installed: true})
  const user = join(f.home, 'android-user')
  vi.stubEnv('ANDROID_USER_HOME', user)

  expect(await f.run()).toEqual(0)
  expect(existsSync(join(user, 'avd', `${AVD}.avd`, 'config.ini'))).toEqual(
    true,
  )
})

test('registers a pinned emulator already in place that has no package.xml and creates a deleted AVD on it', async () => {
  const f = fixture({installed: true})
  rmSync(join(f.sdk, 'emulator', 'package.xml'))

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    `avdmanager create avd --name thumbjar --package ${IMAGE} --device pixel_6 < "no\\n"`,
    'jar',
  ])
  const output = f.stdout()
  expect(output).toContain('✓ emulator 37.2.12 (build 16428233)\n')
  expect(output).toContain(
    'Creating AVD thumbjar: pixel_6, 4096 MB RAM, 4 cores\n',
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
    `sdkmanager --sdk_root=${f.sdk} platform-tools`,
    'install-emulator 16428233 https://dl.google.com/android/repository/emulator-darwin_aarch64-16428233.zip',
    'unzip arm64-v8a revision 7',
    'avdmanager create avd --name thumbjar --package system-images;android-36;google_apis_playstore;arm64-v8a --device pixel_6 < "no\\n"',
    'jar',
  ])
})

test('--api picks the image and the AVD is created on it', async () => {
  const f = fixture({installed: true})

  expect(await f.run({api: '35'})).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    'unzip x86_64 revision 9',
    'avdmanager create avd --name thumbjar --package system-images;android-35;google_apis_playstore;x86_64 --device pixel_6 < "no\\n"',
    'jar',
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
      `    ANDROID_AVD_HOME=${f.avds} avdmanager delete avd --name thumbjar`,
      '',
    ].join('\n'),
  )
  expect(f.config()).toEqual(
    'image.sysdir.1=system-images/android-35/google_apis_playstore/x86_64/\nhw.ramSize=4096\n',
  )
})

test('fails before installing anything when an interrupted create left the AVD folder without its .ini, saying how to remove it', async () => {
  const f = fixture({installed: true, avd: `${IMAGE.split(';').join('/')}/`})
  rmSync(join(f.avds, `${AVD}.ini`))

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual(['java -version'])
  expect(f.stderr()).toEqual(
    [
      `✗ ${join(f.avds, `${AVD}.avd`)} has no ${AVD}.ini beside it, so the emulator does not list it and avdmanager cannot delete it.`,
      '  Remove it and run thumbjar setup again:',
      `    rm -r ${join(f.avds, `${AVD}.avd`)}`,
      '',
    ].join('\n'),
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

test('fails before installing anything when the emulator needs installing and unzip is missing', async () => {
  const f = fixture({tools: ['sdkmanager', 'avdmanager']})

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual(['java -version'])
  expect(f.stderr()).toEqual(
    [
      '✗ unzip is missing (thumbjar unpacks the Android archives with it). Install it with:',
      '    sudo apt install unzip',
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
      '✗ unzip is missing (thumbjar unpacks the Android archives with it). Install it with:',
      '    brew install unzip',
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
  const f = fixture({tools: ['unzip']})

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

/** Hang tests give the tool 1 second, which the 5 seconds to stop it and 2 of grace bound; a regression fails here. */
const HANG_TIMEOUT = 15_000

test(
  'fails naming sdkmanager and its bound when sdkmanager does not finish in time, and leaves none of its processes',
  {timeout: HANG_TIMEOUT},
  async () => {
    const f = fixture({installed: true})
    rmSync(join(f.sdk, 'platform-tools'), {recursive: true})
    const launcher = hangingLauncher()
    writeFileSync(
      join(f.sdk, 'cmdline-tools', 'latest', 'bin', 'sdkmanager'),
      launcher.script,
    )

    expect(await f.run({sdkmanagerSeconds: 1})).toEqual(1)
    expect(f.stdout()).toContain('working\n')
    expect(f.stderr()).toEqual(
      '✗ sdkmanager did not finish within 1 second installing platform-tools, so thumbjar stopped it.\n',
    )
    expect(f.calls()).toEqual(['java -version'])
    await vi.waitFor(() => expect(launcher.alive()).toEqual([]), {
      timeout: 2_000,
    })
  },
)

test(
  'fails naming avdmanager and its bound when avdmanager does not finish in time, and leaves none of its processes',
  {timeout: HANG_TIMEOUT},
  async () => {
    const f = fixture({installed: true})
    const launcher = hangingLauncher()
    writeFileSync(
      join(f.sdk, 'cmdline-tools', 'latest', 'bin', 'avdmanager'),
      launcher.script,
    )

    expect(await f.run({avdmanagerSeconds: 1})).toEqual(1)
    expect(f.stderr()).toEqual(
      `✗ avdmanager did not finish within 1 second creating AVD thumbjar in ${f.avds}, so thumbjar stopped it.\n`,
    )
    expect(existsSync(join(f.avds, `${AVD}.ini`))).toEqual(false)
    await vi.waitFor(() => expect(launcher.alive()).toEqual([]), {
      timeout: 2_000,
    })
  },
)

// 124 and 137 are what `timeout` and a SIGKILL give, but only a call setup stopped at its bound ran out of time.
test('reports an sdkmanager that exits with 124 at once as exiting, not as running out of time', async () => {
  const f = fixture({installed: true})
  rmSync(join(f.sdk, 'platform-tools'), {recursive: true})
  writeFileSync(
    join(f.sdk, 'cmdline-tools', 'latest', 'bin', 'sdkmanager'),
    `#!${process.execPath}\nprocess.exit(124)\n`,
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    `✗ sdkmanager exited with 124, and ${f.sdk} still lacks platform-tools. Its output above says why.\n`,
  )
})

test('reports an avdmanager that exits with 137 at once as exiting, not as running out of time', async () => {
  const f = fixture({installed: true})
  writeFileSync(
    join(f.sdk, 'cmdline-tools', 'latest', 'bin', 'avdmanager'),
    `#!${process.execPath}\nprocess.exit(137)\n`,
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    `✗ avdmanager exited with 137 without creating AVD thumbjar in ${f.avds}. Its output above says why.\n`,
  )
})

// As the kernel's OOM killer ends a JVM.
test('reports an sdkmanager SIGKILLed by something else as exiting, not as running out of time', async () => {
  const f = fixture({installed: true})
  rmSync(join(f.sdk, 'platform-tools'), {recursive: true})
  writeFileSync(
    join(f.sdk, 'cmdline-tools', 'latest', 'bin', 'sdkmanager'),
    `#!${process.execPath}\nprocess.kill(process.pid, 'SIGKILL')\n`,
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    `✗ sdkmanager exited with 137, and ${f.sdk} still lacks platform-tools. Its output above says why.\n`,
  )
})

test('fails before installing anything, with the other missing prerequisites, when /dev/kvm is not usable and --with-kvm is not given', async () => {
  const f = fixture({java: false})
  f.kvmAccess.push('denied')

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual([])
  const stderr = f.stderr()
  expect(stderr).toContain(
    '✗ /dev/kvm is not readable and writable by this user, so the emulator cannot use KVM. Run thumbjar setup --with-kvm to let every user open it, or run:\n',
  )
  expect(stderr).toContain('✗ Java 17 or later is missing')
  expect(existsSync(join(f.sdk, 'platform-tools'))).toEqual(false)
})

test('with --with-kvm, lets every user open /dev/kvm with sudo before installing anything, then sets up as usual', async () => {
  const f = fixture({installed: true})
  f.kvmAccess.push('denied', 'usable')

  expect(await f.run({withKvm: true})).toEqual(0)
  expect(f.calls()).toEqual([
    'java -version',
    'sudo -n tee /etc/udev/rules.d/99-kvm4all.rules',
    'sudo -n udevadm control --reload-rules',
    'sudo -n udevadm trigger --name-match=kvm',
    `avdmanager create avd --name thumbjar --package ${IMAGE} --device pixel_6 < "no\\n"`,
    'jar',
  ])
  expect(f.stdout()).toContain(
    '✓ /dev/kvm, readable and writable by every user through /etc/udev/rules.d/99-kvm4all.rules\n✓ platform-tools\n',
  )
})

test('on macOS, --with-kvm notes it does nothing, and /dev/kvm is not checked', async () => {
  const f = fixture()
  f.kvmAccess.push('missing')

  expect(
    await f.run({platform: 'darwin', arch: 'arm64', withKvm: true}),
  ).toEqual(0)
  const stdout = f.stdout()
  expect(stdout).toContain(
    'avdmanager\n--with-kvm does nothing on macOS, where the emulator uses Hypervisor.framework, not /dev/kvm.\nInstalling',
  )
  expect(stdout).not.toContain('✓ /dev/kvm')
})

test('fetches the uiautomator2 server jar last, saying when it downloaded it rather than found it in place', async () => {
  const f = fixture({installed: true})
  f.jar.push({path: JAR, downloaded: true})

  expect(await f.run()).toEqual(0)
  expect(f.stdout()).toContain(
    `✓ AVD thumbjar (${IMAGE})\n✓ uiautomator2 server jar ${JAR}, downloaded\n`,
  )
})

test('retries a failed jar download twice, logging each failure, and fails naming the last after three', async () => {
  const f = fixture({installed: true})
  f.jar.push(
    new Error(
      'u2.jar download failed: 504 Gateway Timeout from https://github.com/x',
    ),
    {
      path: JAR,
      downloaded: true,
    },
  )

  expect(await f.run()).toEqual(0)
  expect(f.calls().filter((line) => line === 'jar')).toEqual(['jar', 'jar'])
  expect(f.stdout()).toContain(
    'u2.jar download failed (1): Error: u2.jar download failed: 504 Gateway Timeout from https://github.com/x, retrying\n',
  )

  f.jar.push(
    new Error('a'),
    new Error('b'),
    new Error('u2.jar sha256 abc, expected def'),
  )
  expect(await f.run()).toEqual(1)
  expect(f.calls().filter((line) => line === 'jar')).toEqual([
    'jar',
    'jar',
    'jar',
  ])
  expect(f.stderr()).toEqual(
    '✗ The uiautomator2 server jar did not download after 3 tries: Error: u2.jar sha256 abc, expected def\n',
  )
})

test('does not fetch the jar when an earlier stage failed', async () => {
  const f = fixture({
    installed: true,
    avd: 'system-images/android-35/google_apis_playstore/x86_64/',
  })

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual(['java -version'])
})

test('fails naming the build it found when the install leaves another emulator build in place', async () => {
  const f = fixture({installed: true})
  writeFileSync(
    join(f.sdk, 'emulator', 'source.properties'),
    'Pkg.Revision=37.4.2\nPkg.BuildId=16982698\n',
  )

  expect(
    await setup(
      {api: '36', withKvm: false},
      {
        platform: 'linux',
        arch: 'x64',
        kvmAccess: () => 'usable',
        installEmulator: () => Promise.resolve(),
        stdout: () => {},
        stderr: (text) =>
          writeFileSync(join(f.sdk, 'stderr'), text, {flag: 'a'}),
      },
    ),
  ).toEqual(1)
  expect(readFileSync(join(f.sdk, 'stderr'), 'utf8')).toEqual(
    `✗ ${f.sdk}/emulator after installing it: the emulator is build 16982698 (version 37.4.2), not the pinned build 16428233.\n`,
  )
})

test('replaces an installed Play Store image at another revision', async () => {
  const f = fixture({installed: true})
  const image = join(f.sdk, ...IMAGE.split(';'))
  writeFileSync(join(image, 'source.properties'), 'Pkg.Revision=8\n')
  writeFileSync(join(image, 'package.xml'), '<old/>')
  writeFileSync(join(image, 'old.img'), 'old')

  expect(await f.run()).toEqual(0)
  expect(existsSync(join(image, 'old.img'))).toBe(false)
  expect(readFileSync(join(image, 'source.properties'), 'utf8')).toBe(
    'Pkg.Revision=7\n',
  )
  expect(readFileSync(join(image, 'package.xml'), 'utf8')).toContain(
    '<major>7</major>',
  )
})

test('leaves an existing AVD and its unpinned image alone before downloading', async () => {
  const sysdir = `${IMAGE.split(';').join('/')}/`
  const f = fixture({installed: true, avd: sysdir})
  const properties = join(f.sdk, sysdir, 'source.properties')
  writeFileSync(properties, 'Pkg.Revision=8\n')
  const fetch = vi.mocked(globalThis.fetch)

  const status = await f.run()

  expect(fetch).not.toHaveBeenCalled()
  expect(status).toBe(1)
  expect(f.stderr()).toEqual(
    [
      '✗ The data for AVD thumbjar was created on system image revision 8. Setup requires revision 7.',
      '  Delete it and run thumbjar setup again:',
      `    ANDROID_AVD_HOME=${f.avds} avdmanager delete avd --name thumbjar`,
      '',
    ].join('\n'),
  )
  expect(readFileSync(properties, 'utf8')).toBe('Pkg.Revision=8\n')
  expect(f.config()).toBe(`image.sysdir.1=${sysdir}\nhw.ramSize=4096\n`)
})

test('reports a system image checksum mismatch and keeps the installed image', async () => {
  const f = fixture({installed: true})
  const image = join(f.sdk, ...IMAGE.split(';'))
  writeFileSync(join(image, 'source.properties'), 'Pkg.Revision=8\n')
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('bad zip!')))

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toContain('Android system image archive sha256')
  expect(f.calls()).toEqual(['java -version'])
  expect(readFileSync(join(image, 'source.properties'), 'utf8')).toBe(
    'Pkg.Revision=8\n',
  )
})

test('reports the matching image revision without downloading it', async () => {
  const f = fixture({installed: true})
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)

  expect(await f.run()).toEqual(0)
  expect(fetch).not.toHaveBeenCalled()
  expect(f.stdout()).toContain(`✓ ${IMAGE} (revision 7)`)
})

test('rejects an API without a pinned image before running any tools', async () => {
  const f = fixture()
  expect(await f.run({api: '33'})).toBe(1)
  expect(f.stderr()).toContain(
    'Android API 33 has no pinned Play Store image. Use --api 34, 35 or 36.',
  )
  expect(f.calls()).toEqual([])
})

test('requires unzip when only the image is missing', async () => {
  const f = fixture({installed: true, tools: ['sdkmanager', 'avdmanager']})
  rmSync(join(f.sdk, ...IMAGE.split(';')), {recursive: true})
  expect(await f.run()).toBe(1)
  expect(f.stderr()).toContain('unzip is missing')
  expect(f.calls()).toEqual(['java -version'])
})

test.each([
  {present: true, accepts: false},
  {present: false, accepts: true},
  {present: false, accepts: false},
])(
  'checks the image licence before downloading (present: $present, accepts: $accepts)',
  async ({present, accepts}) => {
    const f = fixture({imageLicence: present, acceptImageLicence: accepts})
    const fetch = vi.mocked(globalThis.fetch)
    const status = await f.run({platform: 'darwin', arch: 'arm64'})
    const calls = f.calls()
    const prompt = calls.indexOf(`sdkmanager --sdk_root=${f.sdk} --licenses`)
    if (present) {
      expect(prompt).toBe(-1)
    } else {
      expect(prompt).toBeGreaterThan(-1)
    }
    if (present || accepts) {
      expect(status).toBe(0)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(calls.indexOf('unzip arm64-v8a revision 7')).toBeGreaterThan(
        prompt,
      )
    } else {
      expect(status).toBe(1)
      expect(fetch).not.toHaveBeenCalled()
      const stderr = f.stderr()
      expect(stderr).toContain('android-sdk-arm-dbt-license')
      expect(stderr).toContain('yes | sdkmanager --licenses')
      expect(
        existsSync(join(f.sdk, 'licenses', 'android-sdk-arm-dbt-license')),
      ).toBe(false)
    }
  },
)

test('removes interrupted image staging before downloading', async () => {
  const f = fixture()
  const staging = join(
    f.sdk,
    ...IMAGE.split(';').slice(0, -1),
    '.thumbjar-system-image-stale',
  )
  mkdirSync(staging, {recursive: true})
  writeFileSync(join(staging, 'archive.zip'), 'partial download')
  const fetch = vi.mocked(globalThis.fetch)
  const respond = fetch.getMockImplementation()!
  fetch.mockImplementation((...args) => {
    expect(existsSync(staging)).toBe(false)
    return respond(...args)
  })
  expect(await f.run()).toBe(0)
})

test('keeps image staging when its owner cannot be signalled', async () => {
  const f = fixture()
  const owner = 54321
  const staging = join(
    f.sdk,
    ...IMAGE.split(';').slice(0, -1),
    `.thumbjar-system-image-${owner}-active`,
  )
  mkdirSync(staging, {recursive: true})
  const kill = process.kill
  const liveness = vi
    .spyOn(process, 'kill')
    .mockImplementation((pid, signal) => {
      if (pid === owner && signal === 0) {
        throw Object.assign(new Error('kill EPERM'), {code: 'EPERM'})
      }
      return kill(pid, signal)
    })
  try {
    expect(await f.run()).toBe(0)
    expect(liveness).toHaveBeenCalledWith(owner, 0)
    expect(existsSync(staging)).toBe(true)
  } finally {
    liveness.mockRestore()
  }
})

test('restores the installed image after an interrupted swap', async () => {
  const f = fixture({installed: true})
  const image = join(f.sdk, ...IMAGE.split(';'))
  const staging = join(image, '..', '.thumbjar-system-image-stale')
  mkdirSync(staging)
  renameSync(image, join(staging, 'previous'))
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('bad zip!')))

  expect(await f.run()).toBe(1)
  expect(f.stderr()).toContain('Android system image archive sha256')
  expect(existsSync(staging)).toBe(false)
  expect(readFileSync(join(image, 'source.properties'), 'utf8')).toBe(
    'Pkg.Revision=7\n',
  )
})

test('budgets 3030 seconds for the timed image install stages', () => {
  expect(TIMED_STAGES_SECONDS).toBe(3030)
})

test('budgets both sdkmanager calls when macOS has neither platform-tools nor the ARM licence', async () => {
  const f = fixture({imageLicence: false, acceptImageLicence: true})

  expect(await f.run({platform: 'darwin', arch: 'arm64'})).toBe(0)
  expect(f.calls().filter((call) => call.startsWith('sdkmanager '))).toEqual([
    `sdkmanager --sdk_root=${f.sdk} platform-tools`,
    `sdkmanager --sdk_root=${f.sdk} --licenses`,
  ])
  expect(SETUP_WORST_SECONDS).toBe(
    37 + 86 + 1807 + 1807 + 510 + 3030 + 127 + 165,
  )
})
