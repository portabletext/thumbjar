import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, expect, test, vi} from 'vitest'
import {hangingLauncher} from '../process.test-support.ts'
import {APPIUM, SIMULATOR, setupIos} from './ios.ts'

vi.setConfig({testTimeout: 30_000})

const WEBDRIVERIO = '/project/node_modules/webdriverio/index.js'

/** The UDID the fake `simctl` gives a `thumbjar` simulator that already exists. */
const EXISTING_UDID = 'C0FFEE00-0000-0000-0000-000000000001'

/** The device types `simctl list devicetypes -j` lists on GitHub's macos-15 runner with Xcode 16.4, newest first. */
const DEVICE_TYPES = [
  'iPhone 17 Pro',
  'iPhone 17 Pro Max',
  'iPhone Air',
  'iPhone 17',
  'iPhone 16 Pro',
  'iPhone 16 Pro Max',
  'iPhone 16e',
  'iPhone 16',
  'iPhone 16 Plus',
  'iPhone 15 Pro',
  'iPhone 15 Pro Max',
  'iPhone 15',
  'iPhone 15 Plus',
  'iPhone 14 Pro',
  'iPhone 14 Pro Max',
  'iPhone 14',
  'iPhone 14 Plus',
  'iPhone SE (3rd generation)',
  'iPhone 13 Pro',
  'iPhone 13 Pro Max',
  'iPhone 13',
  'iPhone 13 mini',
  'iPhone 12 Pro',
  'iPhone 12 Pro Max',
  'iPhone 12',
  'iPhone 12 mini',
  'iPhone SE (2nd generation)',
  'iPhone 11 Pro',
  'iPhone 11 Pro Max',
  'iPhone 11',
  'iPhone Xʀ',
  'iPhone Xs',
  'iPhone Xs Max',
  'iPhone X',
  'iPhone 8',
  'iPhone 8 Plus',
  'iPhone 7',
  'iPhone 7 Plus',
  'iPhone SE (1st generation)',
  'iPhone 6s',
  'iPhone 6s Plus',
  'iPod touch (7th generation)',
  'iPad Pro 11-inch (M4)',
]

type Fixture = {
  problem?:
    | 'download'
    | 'architecture'
    | 'platform'
    | 'bundle'
    | 'executable'
    | 'PlugIns'
  /** A full Xcode, the Command Line Tools only, or no developer directory at all. */
  xcode?: 'full' | 'command-line-tools' | false
  /** The installed iOS runtimes, newest last. */
  runtimes?: string[]
  deviceTypes?: string[]
  /** The runtime lists no `supportedDeviceTypes` at all. */
  noSupportedList?: boolean
  /** A simulator named `thumbjar` already exists, on this runtime: `18.4` for iOS, or `watchOS 26.2`. */
  simulator?: string
  /** Whether that simulator is available. One on a runtime that was removed is not. */
  simulatorAvailable?: boolean
  /** The device type that simulator is on. It defaults to the first of `deviceTypes`, an iPhone. */
  simulatorDeviceType?: string
  simulatorName?: string
  /** The appium installed in ~/.thumbjar/appium, or none. */
  appium?: string | false
  /** The XCUITest driver installed in the APPIUM_HOME inside it, or none. */
  driver?: string | false
  npm?: boolean
  webdriverio?: boolean
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.unstubAllEnvs()
})

/**
 * Fake `xcode-select`, `xcrun` and `npm` on PATH, a developer directory and a home directory. The fake `xcrun simctl`
 * reads and writes the simulators in `state.json`, so a `create` is there for the next call and for a second run. The
 * fake `npm` installs an appium whose `appium` executable installs the driver it is given into `APPIUM_HOME`. Every
 * call goes to `calls.log`.
 */
function fixture(given: Fixture = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'thumbjar-ios-')))
  const bin = join(directory, 'bin')
  const home = join(directory, 'home')
  const developer = join(directory, 'Xcode.app', 'Contents', 'Developer')
  const calls = join(directory, 'calls.log')
  const state = join(directory, 'state.json')
  mkdirSync(bin)
  mkdirSync(home)
  writeFileSync(calls, '')

  const versions = given.runtimes ?? ['18.4']
  const deviceTypes = (given.deviceTypes ?? DEVICE_TYPES).map((name) => ({
    name,
    identifier: `com.apple.CoreSimulator.SimDeviceType.${name.replaceAll(/[^\w]+/g, '-')}`,
    productFamily: name.startsWith('iPhone')
      ? 'iPhone'
      : name.startsWith('iPad')
        ? 'iPad'
        : 'Apple Watch',
  }))
  /** The watch and TV runtimes every Xcode install lists next to the iOS ones, with their own device types. */
  const otherRuntimes = [
    {platform: 'watchOS', version: '26.2', family: 'Apple Watch'},
    {platform: 'tvOS', version: '26.2', family: 'Apple TV'},
  ].map(({platform, version, family}) => ({
    identifier: `com.apple.CoreSimulator.SimRuntime.${platform}-${version.replaceAll('.', '-')}`,
    version,
    name: `${platform} ${version}`,
    platform,
    isAvailable: true,
    supportedDeviceTypes: [
      {
        name: family,
        identifier: `com.apple.CoreSimulator.SimDeviceType.${family.replaceAll(/[^\w]+/g, '-')}`,
        productFamily: family,
      },
    ],
  }))
  const runtimes = [
    ...versions.map((version) => ({
      identifier: `com.apple.CoreSimulator.SimRuntime.iOS-${version.replaceAll('.', '-')}`,
      version,
      name: `iOS ${version}`,
      platform: 'iOS',
      isAvailable: true,
      ...(given.noSupportedList ? {} : {supportedDeviceTypes: deviceTypes}),
    })),
    ...otherRuntimes,
  ]
  const devices: Record<string, unknown[]> = Object.fromEntries(
    runtimes.map((runtime) => [runtime.identifier, []]),
  )
  if (given.simulator !== undefined) {
    const [platform, version] = given.simulator.includes(' ')
      ? given.simulator.split(' ')
      : ['iOS', given.simulator]
    // A simulator whose runtime was removed stays listed under that runtime's identifier.
    const identifier =
      runtimes.find(
        (candidate) =>
          candidate.platform === platform && candidate.version === version,
      )?.identifier ??
      `com.apple.CoreSimulator.SimRuntime.${platform}-${version!.replaceAll('.', '-')}`
    const type =
      given.simulatorDeviceType === undefined
        ? deviceTypes[0]!
        : [
            ...deviceTypes,
            ...otherRuntimes.flatMap((one) => one.supportedDeviceTypes),
          ].find((candidate) => candidate.name === given.simulatorDeviceType)!
    devices[identifier] = [
      {
        name: given.simulatorName ?? SIMULATOR,
        udid: EXISTING_UDID,
        state: 'Shutdown',
        isAvailable: given.simulatorAvailable ?? true,
        deviceTypeIdentifier: type.identifier,
        ...(given.simulatorAvailable === false
          ? {
              availabilityError: `runtime profile not found using "System" match policy`,
            }
          : {}),
      },
    ]
  }
  writeFileSync(state, JSON.stringify({runtimes, deviceTypes, devices}))

  const tool = (name: string, body: string) => {
    writeFileSync(
      join(bin, name),
      `#!${process.execPath}
const fs=require('node:fs')
const path=require('node:path')
const args=process.argv.slice(2)
const state=${JSON.stringify(state)}
const read=()=>JSON.parse(fs.readFileSync(state,'utf8'))
const log=(line)=>fs.appendFileSync(${JSON.stringify(calls)},line+'\\n')
const put=(file,content)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,content)}
${body}
`,
    )
    chmodSync(join(bin, name), 0o755)
  }

  if (given.xcode !== false) {
    const path =
      given.xcode === 'command-line-tools'
        ? join(directory, 'CommandLineTools')
        : developer
    mkdirSync(path, {recursive: true})
    if (given.xcode !== 'command-line-tools') {
      mkdirSync(join(path, 'Applications', 'Simulator.app'), {recursive: true})
    }
    tool(
      'xcode-select',
      `log('xcode-select '+args.join(' '))
if(args[0]!=='-p')process.exit(1)
console.log(${JSON.stringify(path)})`,
    )
  }
  tool('sysctl', `console.log('1')`)
  tool(
    'plutil',
    `console.log(JSON.parse(fs.readFileSync(args.at(-1),'utf8'))[args[1]])`,
  )
  tool(
    'xcrun',
    `if(args[0]==='lipo' && args[1]==='-archs'){console.log('${given.problem === 'architecture' ? 'x86_64' : 'arm64'}');process.exit(0)}
if(args.slice(0,4).join(' ')==='vtool -arch arm64 -show-build'){
  console.log(' platform ${given.problem === 'platform' ? 'IOS' : 'IOSSIMULATOR'}');process.exit(0)
}
log('xcrun '+args.join(' '))
if(args[0]!=='simctl')process.exit(1)
const s=read()
if(args[1]==='list'&&args[2]==='runtimes'){console.log(JSON.stringify({runtimes:s.runtimes}))}
else if(args[1]==='list'&&args[2]==='devicetypes'){console.log(JSON.stringify({devicetypes:s.deviceTypes}))}
else if(args[1]==='list'&&args[2]==='devices'){console.log(JSON.stringify({devices:s.devices}))}
else if(args[1]==='create'){
  const [name,type,runtime]=args.slice(2)
  if(!s.deviceTypes.some((d)=>d.identifier===type)){console.error('Invalid device type: '+type);process.exit(1)}
  if(!s.runtimes.some((r)=>r.identifier===runtime)){console.error('Invalid runtime: '+runtime);process.exit(1)}
  const udid='C0FFEE00-0000-0000-0000-00000000000'+(Object.values(s.devices).flat().length+2)
  s.devices[runtime].push({name,udid,state:'Shutdown',isAvailable:true,deviceTypeIdentifier:type})
  fs.writeFileSync(state,JSON.stringify(s))
  console.log(udid)
}
else process.exit(1)`,
  )
  const root = join(home, '.thumbjar', 'appium')
  const appiumHome = join(root, 'home')
  const wda = join(
    appiumHome,
    'node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent',
  )
  const cache = join(root, 'wda')
  const runner = join(cache, '13.4.2-arm64/WebDriverAgentRunner-Runner.app')
  const info = JSON.stringify({
    CFBundleIdentifier:
      given.problem === 'bundle'
        ? 'wrong'
        : 'com.facebook.WebDriverAgentRunner.xctrunner',
    CFBundleExecutable: 'Runner',
  })
  if (given.driver) {
    mkdirSync(wda, {recursive: true})
    writeFileSync(
      join(wda, 'package.json'),
      JSON.stringify({version: '13.4.2'}),
    )
    const plugin = join(runner, 'PlugIns/WebDriverAgentRunner.xctest')
    mkdirSync(plugin, {recursive: true})
    writeFileSync(join(plugin, 'WebDriverAgentRunner'), 'binary', {mode: 0o755})
    writeFileSync(join(runner, 'Info.plist'), info)
    writeFileSync(join(runner, 'Runner'), 'binary', {mode: 0o755})
  }
  /** The `appium` an install leaves in the prefix: it installs the driver it is given into `APPIUM_HOME`. */
  const appiumBinary = `#!${process.execPath}
const fs=require('node:fs')
const path=require('node:path')
const args=process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(calls)},'appium '+args.join(' ')+' in '+process.env.APPIUM_HOME+'\\n')
if(args[0]!=='driver')process.exit(1)
if(args[1]==='run'){
  const outdir=args.at(-1).slice('--outdir='.length)
  if(fs.existsSync(outdir)){console.error(outdir+' already exists');process.exit(1)}
  const dest=path.join(outdir,'WebDriverAgentRunner-Runner.app')
  fs.mkdirSync(dest,{recursive:true})
  if(${given.problem === 'download'}){console.error('network unavailable');process.exit(2)}
  fs.writeFileSync(path.join(dest,'Info.plist'),${JSON.stringify(info)})
  if(${given.problem !== 'executable'})fs.writeFileSync(path.join(dest,'Runner'),'binary',{mode:0o755})
  if(${given.problem !== 'PlugIns'}){
    const plugin=path.join(dest,'PlugIns/WebDriverAgentRunner.xctest')
    fs.mkdirSync(plugin,{recursive:true})
    fs.writeFileSync(path.join(plugin,'WebDriverAgentRunner'),'binary',{mode:0o755})
  }
  process.exit(0)
}
const file=path.join(process.env.APPIUM_HOME,'node_modules','appium-xcuitest-driver','package.json')
if(args[1]==='uninstall'){
  if(!fs.existsSync(file)){console.error("No driver named '"+args[2]+"' is installed");process.exit(1)}
  fs.rmSync(path.dirname(file),{recursive:true,force:true})
  process.exit(0)
}
if(args[1]!=='install')process.exit(1)
// Appium 4 refuses to install over a driver that is already registered, and tells the caller to update it.
if(fs.existsSync(file)){console.error("A driver named 'xcuitest' is already installed. Did you mean to update? 'appium driver update'");process.exit(1)}
fs.mkdirSync(path.dirname(file),{recursive:true})
const wda=${JSON.stringify(wda)}
fs.mkdirSync(wda,{recursive:true})
fs.writeFileSync(path.join(wda,'package.json'),JSON.stringify({version:'13.4.2'}))
fs.writeFileSync(file,JSON.stringify({name:'appium-xcuitest-driver',version:args[2].split('@').pop()}))
`
  /** Writes an `appium` of `version` into the prefix, as `npm install --prefix` does. */
  const installAppium = (version: string) => {
    mkdirSync(join(root, 'node_modules', 'appium'), {recursive: true})
    writeFileSync(
      join(root, 'node_modules', 'appium', 'package.json'),
      JSON.stringify({name: 'appium', version}),
    )
    mkdirSync(join(root, 'node_modules', '.bin'), {recursive: true})
    writeFileSync(join(root, 'node_modules', '.bin', 'appium'), appiumBinary)
    chmodSync(join(root, 'node_modules', '.bin', 'appium'), 0o755)
  }
  if (given.npm !== false) {
    tool(
      'npm',
      `log('npm '+args.join(' '))
const root=args[args.indexOf('--prefix')+1]
const version=args[args.length-1].split('@').pop()
put(path.join(root,'node_modules','appium','package.json'),JSON.stringify({name:'appium',version}))
put(path.join(root,'node_modules','.bin','appium'),${JSON.stringify(appiumBinary)})
fs.chmodSync(path.join(root,'node_modules','.bin','appium'),0o755)
console.log('added 1 package')`,
    )
  }
  if (given.appium !== undefined && given.appium !== false) {
    installAppium(given.appium)
  }
  if (given.driver !== undefined && given.driver !== false) {
    mkdirSync(join(appiumHome, 'node_modules', 'appium-xcuitest-driver'), {
      recursive: true,
    })
    writeFileSync(
      join(
        appiumHome,
        'node_modules',
        'appium-xcuitest-driver',
        'package.json',
      ),
      JSON.stringify({
        name: 'appium-xcuitest-driver',
        version: given.driver,
      }),
    )
  }

  vi.stubEnv('PATH', bin)
  vi.stubEnv('HOME', home)
  vi.stubEnv('APPIUM_HOME', undefined)
  cleanups.push(() => rmSync(directory, {recursive: true, force: true}))

  const stdout: string[] = []
  const stderr: string[] = []
  const run = (
    options: {
      platform?: NodeJS.Platform
      tablet?: boolean
      nodeArch?: string
      simctlSeconds?: number
      npmSeconds?: number
    } = {},
  ) =>
    setupIos({
      tablet: options.tablet ?? false,
      platform: options.platform ?? 'darwin',
      nodeArch: options.nodeArch ?? 'arm64',
      resolveWebdriverio: () => {
        if (given.webdriverio === false) {
          throw new Error('Cannot find module webdriverio')
        }
        return WEBDRIVERIO
      },
      ...(options.simctlSeconds === undefined
        ? {}
        : {simctlSeconds: options.simctlSeconds}),
      ...(options.npmSeconds === undefined
        ? {}
        : {npmSeconds: options.npmSeconds}),
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    })

  return {
    bin,
    home,
    developer,
    root,
    appiumHome,
    cache,
    runner,
    download: expect.stringMatching(
      /^appium driver run xcuitest download-wda -- --platform=ios --kind=sim --outdir=.*\/wda\/[^/ ]+ in .*\/appium\/home$/,
    ),
    run,
    stdout: () => stdout.splice(0).join(''),
    stderr: () => stderr.splice(0).join(''),
    calls: () => {
      const lines = readFileSync(calls, 'utf8').trimEnd().split('\n')
      writeFileSync(calls, '')
      return lines.filter((line) => line !== '')
    },
    devices: () =>
      Object.values(
        (
          JSON.parse(readFileSync(state, 'utf8')) as {
            devices: Record<
              string,
              {name: string; deviceTypeIdentifier: string}[]
            >
          }
        ).devices,
      )
        .flat()
        .map((device) => device.name),
  }
}

/** The XCUITest driver version installed in `appiumHome`, or `undefined` when none is. */
function driverVersion(appiumHome: string): string | undefined {
  const file = join(
    appiumHome,
    'node_modules',
    'appium-xcuitest-driver',
    'package.json',
  )
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as {version: string}).version
    : undefined
}

test('replaces a partial runner only after checking the staged download for the installed WDA', async () => {
  const host = fixture()
  mkdirSync(host.runner, {recursive: true})
  writeFileSync(join(host.runner, 'partial'), '')
  expect(await host.run()).toBe(0)
  const download = host.calls().find((line) => line.includes('download-wda'))
  expect(download).toEqual(host.download)
  expect(download).toContain(`--outdir=${host.cache}/`)
  expect(download).not.toContain('13.4.2-arm64 in ')
  expect(readdirSync(host.cache)).toEqual(['13.4.2-arm64'])
  expect(readdirSync(host.runner).sort()).toEqual([
    'Info.plist',
    'PlugIns',
    'Runner',
  ])
})

test.each([
  'architecture',
  'PlugIns',
  'platform',
  'bundle',
  'executable',
  'download',
] as const)(
  'a bad WDA %s fails setup without publishing the runner',
  async (problem) => {
    const host = fixture({problem})
    expect(await host.run()).toBe(1)
    const error = host.stderr()
    expect(error).toContain(
      problem === 'download' ? 'network unavailable' : problem,
    )
    expect(error).toContain('rerun thumbjar setup ios')
    expect(readdirSync(host.cache)).toEqual([])
  },
)

test('a Node running as x64 on an arm64 Mac fails before downloading anything', async () => {
  const host = fixture()
  expect(await host.run({nodeArch: 'x64'})).toBe(1)
  expect(host.calls().some((line) => line.includes('download-wda'))).toBe(false)
  const error = host.stderr()
  expect(error).toContain('Node runs as x86_64 on an arm64 Mac')
  expect(error).toContain('native arm64 Node')
  expect(error).toContain('rerun thumbjar setup ios')
  expect(existsSync(host.cache)).toBe(false)
})

test.each(['download', 'PlugIns'] as const)(
  'a failed WDA %s leaves an existing target directory untouched',
  async (problem) => {
    const host = fixture({problem})
    mkdirSync(host.runner, {recursive: true})
    writeFileSync(join(host.runner, 'partial'), 'keep')
    expect(await host.run()).toBe(1)
    expect(readFileSync(join(host.runner, 'partial'), 'utf8')).toBe('keep')
    expect(readdirSync(host.cache)).toEqual(['13.4.2-arm64'])
  },
)

test('removes stale download directories and nothing else from the cache', async () => {
  const host = fixture()
  mkdirSync(join(host.cache, '.download-old/inner'), {recursive: true})
  mkdirSync(join(host.cache, '9.9.9-arm64'), {recursive: true})
  writeFileSync(join(host.cache, 'note'), '')
  expect(await host.run()).toBe(0)
  expect(readdirSync(host.cache).sort()).toEqual([
    '13.4.2-arm64',
    '9.9.9-arm64',
    'note',
  ])
})

test('the simulator is `thumbjar`', () => {
  expect(SIMULATOR).toEqual('thumbjar')
})

test('with everything present it prints a ✓ for each item and installs nothing', async () => {
  const f = fixture({
    simulator: '18.4',
    appium: APPIUM.appium,
    driver: APPIUM.driver.version,
  })

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
    'xcrun simctl list devices -j',
  ])
  expect(f.stdout()).toEqual(
    [
      `✓ Xcode ${f.developer}`,
      '✓ iOS 18.4 runtime',
      `✓ webdriverio ${WEBDRIVERIO}`,
      '✓ simulator thumbjar (iOS 18.4)',
      `✓ appium ${APPIUM.appium}`,
      `✓ appium driver xcuitest ${APPIUM.driver.version}`,
      '✓ WebDriverAgent 13.4.2 (arm64) already prepared',
      '',
    ].join('\n'),
  )
  expect(f.stderr()).toEqual('')
})

test('with everything missing it creates the simulator and installs Appium and the driver, and a second run changes nothing', async () => {
  const f = fixture()

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
    'xcrun simctl list devices -j',
    'xcrun simctl list devicetypes -j',
    'xcrun simctl create thumbjar com.apple.CoreSimulator.SimDeviceType.iPhone-17 com.apple.CoreSimulator.SimRuntime.iOS-18-4',
    `npm install --prefix ${f.root} appium@${APPIUM.appium}`,
    `appium driver install xcuitest@${APPIUM.driver.version} in ${f.appiumHome}`,
    f.download,
  ])
  expect(f.stdout()).toEqual(
    [
      `✓ Xcode ${f.developer}`,
      '✓ iOS 18.4 runtime',
      `✓ webdriverio ${WEBDRIVERIO}`,
      'Creating simulator thumbjar: iPhone 17 on iOS 18.4',
      '✓ simulator thumbjar (iPhone 17, iOS 18.4)',
      `Installing appium ${APPIUM.appium} in ${f.root}`,
      'added 1 package',
      `✓ appium ${APPIUM.appium}`,
      `Installing the xcuitest driver ${APPIUM.driver.version} in ${f.appiumHome}`,
      `✓ appium driver xcuitest ${APPIUM.driver.version}`,
      'Downloading WebDriverAgent 13.4.2 (arm64)',
      '✓ WebDriverAgent 13.4.2 (arm64)',
      '',
    ].join('\n'),
  )
  expect(f.devices()).toEqual(['thumbjar'])
  expect(f.stderr()).toEqual('')

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
    'xcrun simctl list devices -j',
  ])
  expect(f.devices()).toEqual(['thumbjar'])
  expect(f.stderr()).toEqual('')
})

test('fails on a host other than macOS before checking anything', async () => {
  const f = fixture()

  expect([
    await f.run({platform: 'linux'}),
    await f.run({platform: 'win32'}),
  ]).toEqual([1, 1])
  expect(f.calls()).toEqual([])
  expect(f.stdout()).toEqual('')
  expect(f.stderr()).toEqual(
    [
      '✗ thumbjar setup ios runs on macOS, not linux: the iOS Simulator comes with Xcode, which is macOS only.',
      '✗ thumbjar setup ios runs on macOS, not win32: the iOS Simulator comes with Xcode, which is macOS only.',
      '',
    ].join('\n'),
  )
})

test('lists every missing prerequisite with the command that installs it and installs nothing', async () => {
  const f = fixture({xcode: false, webdriverio: false})

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual([])
  expect(f.stdout()).toEqual('')
  expect(f.stderr()).toEqual(
    [
      '✗ Xcode is missing: `xcode-select -p` names no developer directory. Install Xcode from the App Store, then select it with:',
      '    sudo xcode-select -s /Applications/Xcode.app',
      '✗ webdriverio is missing (the iOS driver needs this optional peer dependency). Install it with:',
      '    npm install --save-dev webdriverio',
      '',
    ].join('\n'),
  )
  expect(existsSync(f.root)).toEqual(false)
})

test('says how to select a full Xcode when only the Command Line Tools are installed', async () => {
  const f = fixture({xcode: 'command-line-tools'})

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual(['xcode-select -p'])
  expect(f.stderr()).toContain(
    'is the Command Line Tools, not a full Xcode, and the iOS Simulator comes with a full Xcode. Install Xcode from the App Store, then select it with:\n    sudo xcode-select -s /Applications/Xcode.app\n',
  )
})

test('says how to download a runtime when no iOS runtime is installed', async () => {
  const f = fixture({runtimes: []})

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
  ])
  expect(f.stderr()).toEqual(
    [
      '✗ No iOS runtime is installed, so there is no simulator to type on. Install one with:',
      '    xcodebuild -downloadPlatform iOS',
      '',
    ].join('\n'),
  )
})

test('creates the simulator on the newest installed iOS runtime', async () => {
  const f = fixture({runtimes: ['17.5', '26.1', '18.4']})

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toContain(
    'xcrun simctl create thumbjar com.apple.CoreSimulator.SimDeviceType.iPhone-17 com.apple.CoreSimulator.SimRuntime.iOS-26-1',
  )
  expect(f.stdout()).toContain('✓ simulator thumbjar (iPhone 17, iOS 26.1)\n')
})

test.each([
  {
    deviceTypes: ['iPhone 17', 'iPhone 17 Pro', 'iPhone Air', 'iPhone 16e'],
    picked: 'iPhone 17',
  },
  {
    deviceTypes: ['iPhone 16 Pro Max', 'iPhone 16 Plus', 'iPhone 16 Pro'],
    picked: 'iPhone 16 Pro',
  },
  {
    deviceTypes: ['iPhone 13 mini', 'iPhone 13', 'iPad Pro 11-inch (M4)'],
    picked: 'iPhone 13',
  },
  {
    deviceTypes: ['iPhone 16', 'iPhone 15', 'iPhone 11'],
    picked: 'iPhone 16',
  },
])('picks $picked out of $deviceTypes', async ({deviceTypes, picked}) => {
  const f = fixture({deviceTypes})

  expect(await f.run()).toEqual(0)
  expect(f.stdout()).toContain(`✓ simulator thumbjar (${picked}, iOS 18.4)\n`)
})

test('adds the newest supported 11-inch Pro only with --tablet', async () => {
  const host = fixture({
    deviceTypes: [
      'iPhone 17',
      'iPad Pro 11-inch-M4-8GB',
      'iPad Pro 13-inch-M5',
      'iPad Pro 11-inch-M10-8GB',
      'iPad Pro 11-inch-M5-8GB',
    ],
  })
  expect(await host.run()).toBe(0)
  expect(host.devices()).toEqual(['thumbjar'])
  expect(await host.run({tablet: true})).toBe(0)
  expect(host.calls()).toContain(
    'xcrun simctl create thumbjar-tablet com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M10-8GB com.apple.CoreSimulator.SimRuntime.iOS-18-4',
  )
  expect(await host.run({tablet: true})).toBe(0)
  expect(host.devices()).toEqual(['thumbjar', 'thumbjar-tablet'])
})

test('treats phone and tablet alike when the runtime lists no supported device types', async () => {
  const host = fixture({
    noSupportedList: true,
    deviceTypes: ['iPhone 17', 'iPad Pro 11-inch-M4-8GB'],
  })
  expect(await host.run({tablet: true})).toBe(0)
  expect(host.devices()).toEqual(['thumbjar', 'thumbjar-tablet'])
})

test('does not substitute another iPad', async () => {
  const host = fixture({deviceTypes: ['iPhone 17', 'iPad mini']})
  expect(await host.run({tablet: true})).toBe(1)
  expect(host.stderr()).toContain('iPad Pro 11-inch')
})

test('refuses a phone named thumbjar-tablet', async () => {
  const host = fixture({simulator: '18.4', simulatorName: 'thumbjar-tablet'})
  expect(await host.run({tablet: true})).toBe(1)
  expect(host.stderr()).toMatch(
    /thumbjar-tablet.*iPad Pro 11-inch.*setup ios --tablet/,
  )
})

test('fails when the runtime supports no iPhone to create the simulator on', async () => {
  const f = fixture({deviceTypes: ['iPad Pro 11-inch (M4)', 'Apple Watch']})

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    '✗ The iOS 18.4 runtime supports no iPhone, so thumbjar cannot create the thumbjar simulator. Install another iOS runtime with `xcodebuild -downloadPlatform iOS`.\n',
  )
  expect(f.devices()).toEqual([])
})

test('leaves a thumbjar simulator that already exists as it is, whichever runtime it is on', async () => {
  const f = fixture({runtimes: ['17.5', '18.4'], simulator: '17.5'})

  expect(await f.run()).toEqual(0)
  expect(f.calls()).not.toContain(
    expect.stringContaining('xcrun simctl create'),
  )
  expect(f.stdout()).toContain('✓ simulator thumbjar (iOS 17.5)\n')
  expect(f.devices()).toEqual(['thumbjar'])
})

test('fails naming the unavailable thumbjar simulator and how to remove it, and creates none', async () => {
  const f = fixture({
    runtimes: ['18.4'],
    simulator: '16.2',
    simulatorAvailable: false,
  })

  expect(await f.run()).toEqual(1)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
    'xcrun simctl list devices -j',
  ])
  expect(f.stderr()).toEqual(
    [
      `✗ The simulator named thumbjar (${EXISTING_UDID}) cannot run: its runtime is not installed. Remove it, then run thumbjar setup ios again:`,
      `    xcrun simctl delete ${EXISTING_UDID}`,
      '',
    ].join('\n'),
  )
  expect(f.devices()).toEqual(['thumbjar'])
})

test('fails naming a thumbjar simulator that is not an iPhone, and creates none', async () => {
  const f = fixture({
    simulator: '18.4',
    simulatorDeviceType: 'iPad Pro 11-inch (M4)',
  })

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      `✗ The simulator named thumbjar (${EXISTING_UDID}) is an iPad, and thumbjar types on an iPhone. Remove it, then run thumbjar setup ios again:`,
      `    xcrun simctl delete ${EXISTING_UDID}`,
      '',
    ].join('\n'),
  )
  expect(f.devices()).toEqual(['thumbjar'])
})

test('fails naming a thumbjar simulator on another platform, and creates none', async () => {
  const f = fixture({
    simulator: 'watchOS 26.2',
    simulatorDeviceType: 'Apple Watch',
  })

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      `✗ The simulator named thumbjar (${EXISTING_UDID}) runs watchOS 26.2, and thumbjar types on iOS. Remove it, then run thumbjar setup ios again:`,
      `    xcrun simctl delete ${EXISTING_UDID}`,
      '',
    ].join('\n'),
  )
  expect(f.devices()).toEqual(['thumbjar'])
})

test('fails naming `xcrun simctl` when it does not work', async () => {
  const f = fixture()
  writeFileSync(
    join(f.bin, 'xcrun'),
    `#!${process.execPath}\nconsole.error('xcrun: error: unable to find utility "simctl"')\nprocess.exit(72)\n`,
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      '✗ `xcrun simctl list runtimes available -j` exited with 72, so thumbjar cannot read the installed iOS runtimes. Check the Xcode install with:',
      '    xcrun simctl list runtimes',
      '',
    ].join('\n'),
  )
})

test('replaces an appium at another version and keeps the driver that is at the pin', async () => {
  const f = fixture({
    simulator: '18.4',
    appium: '3.1.0',
    driver: APPIUM.driver.version,
  })

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
    'xcrun simctl list devices -j',
    `npm install --prefix ${f.root} appium@${APPIUM.appium}`,
  ])
  expect(f.stdout()).toContain(
    `Installing appium ${APPIUM.appium} in ${f.root}, in place of 3.1.0\n`,
  )
})

test('installs the driver into the APPIUM_HOME inside ~/.thumbjar/appium, leaving ~/.appium alone', async () => {
  const f = fixture({
    simulator: '18.4',
    appium: APPIUM.appium,
  })

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
    'xcrun simctl list devices -j',
    `appium driver install xcuitest@${APPIUM.driver.version} in ${f.appiumHome}`,
    f.download,
  ])
  expect(existsSync(join(f.home, '.appium'))).toEqual(false)
})

test('uninstalls a driver at another version before installing the pinned one', async () => {
  const f = fixture({
    simulator: '18.4',
    appium: APPIUM.appium,
    driver: '12.0.0',
  })

  expect(await f.run()).toEqual(0)
  expect(f.calls()).toEqual([
    'xcode-select -p',
    'xcrun simctl list runtimes available -j',
    'xcrun simctl list devices -j',
    `appium driver uninstall xcuitest in ${f.appiumHome}`,
    `appium driver install xcuitest@${APPIUM.driver.version} in ${f.appiumHome}`,
  ])
  expect(f.stdout()).toContain(
    `Installing the xcuitest driver ${APPIUM.driver.version} in ${f.appiumHome}, in place of 12.0.0\n`,
  )
  expect(driverVersion(f.appiumHome)).toEqual(APPIUM.driver.version)
  expect(f.stderr()).toEqual('')
})

test('fails when the driver at another version cannot be uninstalled', async () => {
  const f = fixture({
    simulator: '18.4',
    appium: APPIUM.appium,
    driver: '12.0.0',
  })
  writeFileSync(
    join(f.root, 'node_modules', '.bin', 'appium'),
    `#!${process.execPath}\nconsole.error('driver uninstall failed')\nprocess.exit(1)\n`,
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      'driver uninstall failed',
      `✗ appium exited with 1, and ${f.appiumHome} still has the xcuitest driver 12.0.0. Its output above says why.`,
      '',
    ].join('\n'),
  )
})

test('fails before installing anything when npm is missing and something needs installing', async () => {
  const f = fixture({simulator: '18.4', npm: false})

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    '✗ npm is missing (thumbjar installs Appium and the XCUITest driver with it). It comes with Node; install Node 24 or later.\n',
  )
  expect(existsSync(f.root)).toEqual(false)
})

test('needs no npm when Appium and the driver are already at the pinned versions', async () => {
  const f = fixture({
    simulator: '18.4',
    appium: APPIUM.appium,
    driver: APPIUM.driver.version,
    npm: false,
  })

  expect(await f.run()).toEqual(0)
  expect(f.stderr()).toEqual('')
})

/** Hang tests give the tool 1 second, which the 5 seconds to stop it and 2 of grace bound; a regression fails here. */
const HANG_TIMEOUT = 15_000

test(
  'fails naming xcrun and its bound when simctl does not finish in time, and leaves none of its processes',
  {timeout: HANG_TIMEOUT},
  async () => {
    const f = fixture()
    const launcher = hangingLauncher()
    writeFileSync(join(f.bin, 'xcrun'), launcher.script)

    expect(await f.run({simctlSeconds: 1})).toEqual(1)
    expect(f.stderr()).toEqual(
      '✗ `xcrun simctl list runtimes available -j` did not finish within 1 second, so thumbjar stopped it.\n',
    )
    await vi.waitFor(() => expect(launcher.alive()).toEqual([]), {
      timeout: 2_000,
    })
  },
)

test(
  'fails naming npm and its bound when the Appium install does not finish in time, and leaves none of its processes',
  {timeout: HANG_TIMEOUT},
  async () => {
    const f = fixture({simulator: '18.4'})
    const launcher = hangingLauncher()
    writeFileSync(join(f.bin, 'npm'), launcher.script)

    expect(await f.run({npmSeconds: 1})).toEqual(1)
    expect(f.stderr()).toEqual(
      `✗ npm did not finish within 1 second installing appium@${APPIUM.appium}, so thumbjar stopped it.\n`,
    )
    await vi.waitFor(() => expect(launcher.alive()).toEqual([]), {
      timeout: 2_000,
    })
  },
)

test('fails when npm exits without installing the pinned appium', async () => {
  const f = fixture({simulator: '18.4'})
  writeFileSync(
    join(f.bin, 'npm'),
    `#!${process.execPath}\nconsole.error('npm error 404')\nprocess.exit(1)\n`,
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      'npm error 404',
      `✗ npm exited with 1, and ${f.root} still has no appium ${APPIUM.appium}. Its output above says why.`,
      '',
    ].join('\n'),
  )
})

test('fails when the driver install leaves another version in place', async () => {
  const f = fixture({simulator: '18.4', appium: APPIUM.appium})
  mkdirSync(join(f.root, 'node_modules', '.bin'), {recursive: true})
  writeFileSync(
    join(f.root, 'node_modules', '.bin', 'appium'),
    `#!${process.execPath}\nconsole.error('driver install failed')\nprocess.exit(1)\n`,
  )
  chmodSync(join(f.root, 'node_modules', '.bin', 'appium'), 0o755)

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      'driver install failed',
      `✗ appium exited with 1, and ${f.appiumHome} still has no xcuitest driver ${APPIUM.driver.version}. Its output above says why.`,
      '',
    ].join('\n'),
  )
})

test('fails when simctl cannot create the simulator', async () => {
  const f = fixture()
  const state = readFileSync(join(f.bin, 'xcrun'), 'utf8')
  writeFileSync(
    join(f.bin, 'xcrun'),
    state.replace(
      "else if(args[1]==='create'){",
      "else if(args[1]==='create'){console.error('An error was encountered processing the command');process.exit(1)}\nelse if(false){",
    ),
  )

  expect(await f.run()).toEqual(1)
  expect(f.stderr()).toEqual(
    [
      'An error was encountered processing the command',
      '✗ `xcrun simctl create` exited with 1 without creating the thumbjar simulator. Its output above says why.',
      '',
    ].join('\n'),
  )
})
