import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, relative} from 'node:path'
import {afterEach, describe, expect, test, vi} from 'vitest'
import {COMMAND_READ_SECONDS} from '../device/budget.ts'
import {processAlive} from '../process-state.test-support.ts'
import type {Device} from './backend.ts'
import {chooseDevice} from './device.ts'

vi.setConfig({testTimeout: 30_000})

// Short enough for a test, long enough for a fake to answer under the full suite's load.
const SECONDS = {boot: 10, poll: 0.1, signalExit: 2}

type Emulator = {
  /** What the fake emulator does on SIGTERM. */
  onTerm?: 'exit' | 'ignore'
  /** Exit at once with this status instead of booting. */
  crash?: number
  /** The `sys.boot_completed` reads that print nothing before one prints 1. */
  bootReads?: number
  /** Another emulator of the thumbjar AVD, online on this serial, that starts while this one does. */
  concurrent?: string
  /**
   * Another emulator takes this one's console port while it starts: it comes up on adb, still offline, as this one's
   * serial, and this one exits after a while with the port in use, unless a signal ends it first.
   */
  portTaken?: boolean
  /** `adb shell settings put` fails on it, as on a device whose settings provider is not up. */
  settingsFail?: boolean
  /** `adb shell settings put` hangs on it. */
  settingsHang?: boolean
}

type Fixture = {
  /** `adb devices` before the run boots anything: serial, state and, for an emulator, its AVD. */
  devices?: {serial: string; state: string; avd?: string}[]
  /** The AVDs `emulator -list-avds` lists, or `false` for no `emulator` at all. */
  avds?: string[] | false
  /** `false` for no `adb` at all. */
  adb?: false
  emulator?: Emulator
  /**
   * Where the Android SDK holding the fake `adb` and `emulator` is, instead of PATH: `ANDROID_HOME` or
   * `ANDROID_SDK_ROOT` names it, or neither is set and it is in the home directory's default for that platform. A
   * failing `adb` and `emulator` stand on PATH then, which log as `PATH adb` and `PATH emulator`.
   */
  sdk?: 'ANDROID_HOME' | 'ANDROID_SDK_ROOT' | 'darwin' | 'linux'
  /** `DISPLAY`, `:0` unless given; `''` leaves it unset, as on a CI runner. */
  display?: string
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.unstubAllEnvs()
})

/**
 * Fake `adb` and `emulator` on PATH, or in the SDK `sdk` gives. Without `sdk`, ANDROID_HOME names an empty SDK. adb answers from `state.json`, which the fake emulator updates once it is up:
 * its serial is `emulator-5556`, offline for a moment, then `device`. Every call goes to `calls.log`.
 */
function fixture(given: Fixture) {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), 'thumbjar-device-')),
  )
  const bin = join(directory, 'bin')
  const out = join(directory, 'out')
  mkdirSync(bin)
  mkdirSync(out)
  const home = join(directory, 'home')
  // The AVD folder `thumbjar setup android` creates, which a run boots nothing without.
  mkdirSync(join(home, '.android', 'avd'), {recursive: true})
  const sdk =
    given.sdk === 'darwin'
      ? join(home, 'Library', 'Android', 'sdk')
      : given.sdk === 'linux'
        ? join(home, 'Android', 'Sdk')
        : join(directory, 'sdk')
  const tools =
    given.sdk === undefined
      ? {adb: bin, emulator: bin}
      : {adb: join(sdk, 'platform-tools'), emulator: join(sdk, 'emulator')}
  mkdirSync(tools.adb, {recursive: true})
  mkdirSync(tools.emulator, {recursive: true})
  const state = join(directory, 'state.json')
  const calls = join(directory, 'calls.log')
  const pids = join(directory, 'pids')
  const avdHomes = join(directory, 'avd-homes.log')
  writeFileSync(state, JSON.stringify({devices: given.devices ?? []}))
  writeFileSync(calls, '')
  if (given.adb !== false) {
    writeFileSync(
      join(tools.adb, 'adb'),
      `#!${process.execPath}
const fs=require('node:fs')
const args=process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(calls)},'adb '+args.join(' ')+'\\n')
const state=JSON.parse(fs.readFileSync(${JSON.stringify(state)},'utf8'))
if(args[0]==='devices'){
  console.log('List of devices attached')
  for(const d of state.devices)console.log(d.serial+'\\t'+d.state)
  process.exit(0)
}
const device=state.devices.find(d=>d.serial===args[1])
if(args[0]==='-s'&&args[2]==='emu'&&args[3]==='avd'){
  if(!device||!device.avd){console.error('error: no emulator detected');process.exit(1)}
  console.log(device.avd+'\\r\\nOK\\r')
  process.exit(0)
}
if(args[0]==='-s'&&args.slice(2).join(' ')==='shell getprop sys.boot_completed'){
  const reads=(device&&device.reads)||0
  device.reads=reads+1
  fs.writeFileSync(${JSON.stringify(state)},JSON.stringify(state))
  console.log(reads>=${given.emulator?.bootReads ?? 0}?'1':'')
  process.exit(0)
}
${given.emulator?.settingsHang ? `if(args[0]==='-s'&&args.slice(2,5).join(' ')==='shell settings put'){setInterval(()=>{},1000);return}` : ''}
if(args[0]==='-s'&&(args.slice(2,5).join(' ')==='shell settings put'||args.slice(2).join(' ')==='shell input keyevent 82')){
  process.exit(${given.emulator?.settingsFail ? 1 : 0})
}
process.exit(1)
`,
    )
    chmodSync(join(tools.adb, 'adb'), 0o755)
  }
  if (given.avds !== false) {
    const emulator = given.emulator ?? {}
    writeFileSync(
      join(tools.emulator, 'emulator'),
      `#!${process.execPath}
const fs=require('node:fs')
const args=process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(calls)},'emulator '+args.join(' ')+'\\n')
fs.appendFileSync(${JSON.stringify(avdHomes)},(args[0]==='-list-avds'?'list':'boot')+' '+(process.env.ANDROID_AVD_HOME??'unset')+'\\n')
if(args[0]==='-list-avds'){console.log(${JSON.stringify((given.avds ?? []).join('\n'))});process.exit(0)}
fs.appendFileSync(${JSON.stringify(pids)},process.pid+'\\n')
${emulator.crash === undefined ? '' : `console.log('FATAL | no system image');process.exit(${emulator.crash})`}
process.on('SIGTERM',()=>{${emulator.onTerm === 'ignore' ? `console.log('ignoring SIGTERM')` : 'process.exit(143)'}})
const write=(update)=>{const s=JSON.parse(fs.readFileSync(${JSON.stringify(state)},'utf8'));update(s);fs.writeFileSync(${JSON.stringify(state)},JSON.stringify(s))}
const serial='emulator-'+(args.includes('-port')?args[args.indexOf('-port')+1]:'5556')
${emulator.concurrent === undefined ? '' : `write(s=>s.devices.push({serial:${JSON.stringify(emulator.concurrent)},state:'device',avd:'thumbjar'}))`}
${emulator.portTaken ? `write(s=>s.devices.push({serial,state:'offline',avd:'thumbjar'}));setTimeout(()=>{console.log('ERROR | port '+serial.slice(9)+' already in use');process.exit(1)},10000);return` : ''}
setTimeout(()=>write(s=>s.devices.push({serial,state:'offline',avd:'thumbjar'})),100)
setTimeout(()=>write(s=>{s.devices.find(d=>d.serial===serial).state='device'}),300)
setInterval(()=>{},1000)
`,
    )
    chmodSync(join(tools.emulator, 'emulator'), 0o755)
  }
  if (given.sdk !== undefined) {
    for (const name of ['adb', 'emulator']) {
      writeFileSync(
        join(bin, name),
        `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(calls)},'PATH ${name} '+process.argv.slice(2).join(' ')+'\\n')
process.exit(1)
`,
      )
      chmodSync(join(bin, name), 0o755)
    }
  }
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
  vi.stubEnv('HOME', home)
  vi.stubEnv('ANDROID_AVD_HOME', undefined)
  vi.stubEnv('ANDROID_USER_HOME', undefined)
  vi.stubEnv(
    'ANDROID_HOME',
    given.sdk === undefined || given.sdk === 'ANDROID_HOME' ? sdk : undefined,
  )
  vi.stubEnv(
    'ANDROID_SDK_ROOT',
    given.sdk === 'ANDROID_SDK_ROOT' ? sdk : undefined,
  )
  vi.stubEnv('ANDROID_SERIAL', undefined)
  // A desktop's display, unless the test gives none, as on a CI runner.
  vi.stubEnv(
    'DISPLAY',
    given.display === undefined ? ':0' : given.display || undefined,
  )
  const spawned = () =>
    existsSync(pids)
      ? readFileSync(pids, 'utf8').trim().split('\n').map(Number)
      : []
  cleanups.push(() => {
    for (const pid of spawned()) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
    }
    rmSync(directory, {recursive: true, force: true})
  })
  return {
    out,
    sdk,
    home,
    spawned,
    /** The `ANDROID_AVD_HOME` each `emulator` call had, `list` for `-list-avds` and `boot` for the boot. */
    avdHomes: () =>
      existsSync(avdHomes)
        ? readFileSync(avdHomes, 'utf8').trimEnd().split('\n')
        : [],
    serials: () =>
      (
        JSON.parse(readFileSync(state, 'utf8')) as {
          devices: {serial: string}[]
        }
      ).devices.map((device) => device.serial),
    calls: () =>
      readFileSync(calls, 'utf8')
        .trimEnd()
        .split('\n')
        .filter((line) => line !== ''),
  }
}

/** PATH without any directory that holds `name`. */
function withoutTool(name: string) {
  return process.env
    .PATH!.split(':')
    .filter((directory) => !existsSync(join(directory, name)))
    .join(':')
}

function choose(
  options: {
    boot?: boolean
    kill?: (pid: number, signal: NodeJS.Signals) => void
  } = {},
  platform: {platform?: NodeJS.Platform; arch?: string} = {},
) {
  return chooseDevice(
    {boot: options.boot ?? true, signal: new AbortController().signal},
    {
      seconds: SECONDS,
      platform: platform.platform ?? 'linux',
      arch: platform.arch ?? 'x64',
      ...(options.kill === undefined ? {} : {kill: options.kill}),
    },
  )
}

async function startAndClose(device: Device, out: string) {
  const progress: string[] = []
  const started = await device.start(
    out,
    new AbortController().signal,
    (line) => progress.push(line),
  )
  return {started, progress, closed: await device.close()}
}

describe('chooseDevice', () => {
  test('uses the device ANDROID_SERIAL names when adb lists it online, marks it reused, and never boots or closes it', async () => {
    const {out, calls} = fixture({
      devices: [
        {serial: 'emulator-5554', state: 'device', avd: 'thumbjar'},
        {serial: 'R5CT1234', state: 'device'},
      ],
      avds: ['thumbjar'],
    })
    vi.stubEnv('ANDROID_SERIAL', 'R5CT1234')
    const device = await choose()
    expect({
      error: device.error,
      notes: device.notes,
      boots: device.boots,
      reused: device.reused,
      ...(await startAndClose(device, out)),
      calls: calls(),
    }).toEqual({
      error: undefined,
      notes: ['device: R5CT1234, from ANDROID_SERIAL'],
      boots: false,
      reused: true,
      started: {env: {ANDROID_SERIAL: 'R5CT1234'}},
      progress: [],
      closed: undefined,
      calls: ['adb devices'],
    })
  })

  test('fails naming ANDROID_SERIAL when adb does not list it, or lists it offline, and boots nothing', async () => {
    const {calls} = fixture({
      devices: [{serial: 'emulator-5554', state: 'offline', avd: 'thumbjar'}],
      avds: ['thumbjar'],
    })
    vi.stubEnv('ANDROID_SERIAL', 'emulator-5560')
    const missing = await choose()
    vi.stubEnv('ANDROID_SERIAL', 'emulator-5554')
    const offline = await choose()
    expect({
      missing: missing.error,
      offline: offline.error,
      calls: calls(),
    }).toEqual({
      missing:
        'ANDROID_SERIAL is emulator-5560, but `adb devices` does not list it. Check the serial with `adb devices`, or unset ANDROID_SERIAL to use or boot the thumbjar emulator.',
      offline:
        'ANDROID_SERIAL is emulator-5554, but `adb devices` lists it as offline, not device. Check the serial with `adb devices`, or unset ANDROID_SERIAL to use or boot the thumbjar emulator.',
      calls: ['adb devices', 'adb devices'],
    })
  })

  test('reuses a running emulator of the thumbjar AVD, ignoring other devices, marks it reused and never closes it', async () => {
    const {out, calls} = fixture({
      devices: [
        {serial: 'R5CT1234', state: 'device'},
        {serial: 'emulator-5554', state: 'device', avd: 'Pixel_8_API_35'},
        {serial: 'emulator-5558', state: 'device', avd: 'thumbjar'},
      ],
      avds: ['thumbjar'],
    })
    const device = await choose()
    expect({
      notes: device.notes,
      boots: device.boots,
      reused: device.reused,
      ...(await startAndClose(device, out)),
      calls: calls(),
    }).toEqual({
      notes: ['device: reusing the running thumbjar emulator emulator-5558'],
      boots: false,
      reused: true,
      started: {env: {ANDROID_SERIAL: 'emulator-5558'}},
      progress: [],
      closed: undefined,
      calls: [
        'adb devices',
        'adb -s emulator-5554 emu avd name',
        'adb -s emulator-5558 emu avd name',
      ],
    })
  })

  test('takes the first of two running thumbjar emulators and says so', async () => {
    fixture({
      devices: [
        {serial: 'emulator-5554', state: 'device', avd: 'thumbjar'},
        {serial: 'emulator-5556', state: 'device', avd: 'thumbjar'},
      ],
    })
    const device = await choose()
    expect({notes: device.notes, boots: device.boots}).toEqual({
      notes: [
        'device: 2 thumbjar emulators are running (emulator-5554, emulator-5556), reusing the first, emulator-5554',
      ],
      boots: false,
    })
  })

  test('boots the thumbjar AVD when only other devices run, waits for sys.boot_completed, and closes its process group with SIGTERM', async () => {
    const {out, calls, spawned} = fixture({
      devices: [
        {serial: 'R5CT1234', state: 'device'},
        {serial: 'emulator-5554', state: 'device', avd: 'Pixel_8_API_35'},
      ],
      avds: ['Pixel_8_API_35', 'thumbjar'],
      emulator: {bootReads: 2},
    })
    const before = Math.floor(Date.now() / 1000)
    const device = await choose()
    expect(device.boots).toEqual(true)
    const progress: string[] = []
    const started = await device.start(
      out,
      new AbortController().signal,
      (line) => progress.push(line),
    )
    const pid = spawned()[0]!
    expect(processAlive(pid)).toEqual(true)
    const closed = await device.close()
    expect({
      serial: started.env?.ANDROID_SERIAL,
      booted:
        started.booted! >= before &&
        started.booted! <= Math.floor(Date.now() / 1000),
      progress: progress.map((line) => line.replace(/in \d+s$/, 'in Ns')),
      closed,
      alive: processAlive(pid),
      calls: [...new Set(calls())],
    }).toEqual({
      serial: 'emulator-5556',
      booted: true,
      progress: [
        `device: booting the thumbjar emulator, its output in ${join(out, 'emulator.log')}`,
        'device: waiting for emulator-5556 to finish booting',
        'device: emulator-5556 booted in Ns',
      ],
      closed: {
        closed: true,
        line: `device: closed the thumbjar emulator emulator-5556 (pid ${pid}) with SIGTERM`,
      },
      alive: false,
      calls: [
        'adb devices',
        'adb -s emulator-5554 emu avd name',
        'emulator -list-avds',
        'emulator -avd thumbjar -port 5556 -no-snapshot -noaudio -no-boot-anim',
        'adb -s emulator-5556 shell getprop sys.boot_completed',
        'adb -s emulator-5556 shell input keyevent 82',
        'adb -s emulator-5556 shell settings put global window_animation_scale 0',
        'adb -s emulator-5556 shell settings put global transition_animation_scale 0',
        'adb -s emulator-5556 shell settings put global animator_duration_scale 0',
      ],
    })
  })

  test('owns only the emulator on the console port it passed, never one another run starts at the same time', async () => {
    const {out, calls, spawned} = fixture({
      devices: [{serial: 'emulator-5554', state: 'device', avd: 'Pixel_8'}],
      avds: ['thumbjar'],
      emulator: {concurrent: 'emulator-5580'},
    })
    const device = await choose()
    const {started, closed} = await startAndClose(device, out)
    const pid = spawned()[0]!
    expect({
      serial: started.env?.ANDROID_SERIAL,
      closed,
      alive: processAlive(pid),
      emulator: calls().filter((line) => line.startsWith('emulator -avd')),
      other: calls().filter((line) => line.includes('emulator-5580')),
    }).toEqual({
      serial: 'emulator-5556',
      closed: {
        closed: true,
        line: `device: closed the thumbjar emulator emulator-5556 (pid ${pid}) with SIGTERM`,
      },
      alive: false,
      emulator: [
        'emulator -avd thumbjar -port 5556 -no-snapshot -noaudio -no-boot-anim',
      ],
      other: [],
    })
  })

  test('when another emulator takes its console port and the run stops before its own emulator exits, signals only its own process group and never asks that emulator to close', async () => {
    const {out, calls, spawned, serials} = fixture({
      avds: ['thumbjar'],
      emulator: {portTaken: true},
    })
    const signals: string[] = []
    const device = await choose({
      kill: (pid, signal) => {
        signals.push(`${signal} -${pid}`)
        process.kill(-pid, signal)
      },
    })
    const stop = new AbortController()
    const watch = setInterval(() => {
      if (serials().includes('emulator-5554')) {
        stop.abort(new Error('SIGINT'))
      }
    }, 20)
    const started = await device
      .start(out, stop.signal, () => {})
      .then(
        () => 'started',
        (error: Error) => error.message,
      )
      .finally(() => clearInterval(watch))
    const pid = spawned()[0]!
    const alive = processAlive(pid)
    const before = calls().length
    const closed = await device.close()
    expect({
      started,
      alive,
      closed,
      signals,
      closeCalls: calls()
        .slice(before)
        .filter((line) => line.includes('emulator-5554')),
      after: processAlive(pid),
    }).toEqual({
      started: 'SIGINT',
      alive: true,
      closed: {
        closed: true,
        line: `device: closed the thumbjar emulator emulator-5554 (pid ${pid}) with SIGTERM`,
      },
      signals: [`SIGTERM -${pid}`],
      closeCalls: [],
      after: false,
    })
  })

  test.each([
    // A desktop: a window, and the host's GPU.
    {platform: 'linux', arch: 'x64', display: ':0', flags: ''},
    // A hosted ubuntu runner, which sets no DISPLAY: no window, and the software GPU the emulator runner used to give it.
    {
      platform: 'linux',
      arch: 'x64',
      display: '',
      flags: ' -no-window -gpu swiftshader_indirect',
    },
    // A Mac sets no DISPLAY and has a window all the same.
    {
      platform: 'darwin',
      arch: 'arm64',
      display: '',
      flags: ' -gpu swiftshader_indirect',
    },
    {
      platform: 'darwin',
      arch: 'arm64',
      display: ':0',
      flags: ' -gpu swiftshader_indirect',
    },
  ] as const)(
    'boots on $platform $arch with DISPLAY "$display" with "$flags" after the flags every boot has',
    async ({platform, arch, display, flags}) => {
      const {out, calls} = fixture({avds: ['thumbjar'], display})
      const device = await choose({}, {platform, arch})
      await startAndClose(device, out)
      expect(
        calls().filter((line) => line.startsWith('emulator -avd')),
      ).toEqual([
        `emulator -avd thumbjar -port 5554 -no-snapshot -noaudio -no-boot-anim${flags}`,
      ])
    },
  )

  test('lists and boots the AVDs in ~/.android/avd, the directory thumbjar setup android creates the AVD in, by ANDROID_AVD_HOME', async () => {
    const {out, home, avdHomes} = fixture({avds: ['thumbjar']})
    await startAndClose(await choose(), out)
    expect(avdHomes()).toEqual([
      `list ${join(home, '.android', 'avd')}`,
      `boot ${join(home, '.android', 'avd')}`,
    ])
  })

  test('lists and boots the AVDs in the ANDROID_AVD_HOME given, else in avd under ANDROID_USER_HOME', async () => {
    const user = fixture({avds: ['thumbjar']})
    mkdirSync(join(user.home, 'user', 'avd'), {recursive: true})
    vi.stubEnv('ANDROID_USER_HOME', join(user.home, 'user'))
    await startAndClose(await choose(), user.out)
    const given = fixture({avds: ['thumbjar']})
    mkdirSync(join(given.home, 'given'))
    vi.stubEnv('ANDROID_USER_HOME', join(given.home, 'user'))
    vi.stubEnv('ANDROID_AVD_HOME', join(given.home, 'given'))
    await startAndClose(await choose(), given.out)
    expect({user: user.avdHomes(), given: given.avdHomes()}).toEqual({
      user: [
        `list ${join(user.home, 'user', 'avd')}`,
        `boot ${join(user.home, 'user', 'avd')}`,
      ],
      given: [
        `list ${join(given.home, 'given')}`,
        `boot ${join(given.home, 'given')}`,
      ],
    })
  })

  test.each(['missing', 'a file'] as const)(
    'fails naming the AVD folder and thumbjar setup android, and runs no emulator, when ANDROID_AVD_HOME is %s, which the emulator would pass over for another folder',
    async (kind) => {
      const {out, home, avdHomes} = fixture({avds: ['thumbjar']})
      const given = join(home, 'avd')
      if (kind === 'a file') {
        writeFileSync(given, '')
      }
      vi.stubEnv('ANDROID_AVD_HOME', given)
      const device = await choose()
      await expect(
        device.start(out, new AbortController().signal, () => {}),
      ).rejects.toThrow(
        `no device is running and there is no thumbjar AVD to boot: ${given}, the folder thumbjar setup android creates it in, is not a directory. Create it with \`thumbjar setup android\`, or start a device yourself and set ANDROID_SERIAL.`,
      )
      expect({closed: await device.close(), avdHomes: avdHomes()}).toEqual({
        closed: undefined,
        avdHomes: [],
      })
    },
  )

  test('wakes the emulator it booted and turns off its animations once it has booted, before it says so', async () => {
    const {out, calls} = fixture({avds: ['thumbjar']})
    const device = await choose()
    const progress: string[] = []
    const started = await device.start(
      out,
      new AbortController().signal,
      (line) => progress.push(line),
    )
    await device.close()
    expect({
      serial: started.env?.ANDROID_SERIAL,
      after: calls().slice(
        calls().lastIndexOf(
          'adb -s emulator-5554 shell getprop sys.boot_completed',
        ) + 1,
      ),
      last: progress.at(-1)?.replace(/in \d+s$/, 'in Ns'),
    }).toEqual({
      serial: 'emulator-5554',
      after: [
        'adb -s emulator-5554 shell input keyevent 82',
        'adb -s emulator-5554 shell settings put global window_animation_scale 0',
        'adb -s emulator-5554 shell settings put global transition_animation_scale 0',
        'adb -s emulator-5554 shell settings put global animator_duration_scale 0',
      ],
      last: 'device: emulator-5554 booted in Ns',
    })
  })

  test('fails the boot, naming the setting, when the emulator it booted does not take one', async () => {
    const {out} = fixture({avds: ['thumbjar'], emulator: {settingsFail: true}})
    const device = await choose()
    await expect(
      device.start(out, new AbortController().signal, () => {}),
    ).rejects.toThrow(
      `emulator-5554 booted, but \`adb -s emulator-5554 shell input keyevent 82\` exited with status 1, see ${join(out, 'emulator.log')}`,
    )
    expect((await device.close())?.closed).toEqual(true)
  })

  test('fails the boot naming the post-boot command that was running when the boot deadline ran out, not sys.boot_completed', async () => {
    const {out} = fixture({avds: ['thumbjar'], emulator: {settingsHang: true}})
    const device = await chooseDevice(
      {boot: true, signal: new AbortController().signal},
      {seconds: {...SECONDS, boot: 3}, platform: 'linux', arch: 'x64'},
    )
    await expect(
      device.start(out, new AbortController().signal, () => {}),
    ).rejects.toThrow(
      `emulator-5554 finished booting, but \`adb -s emulator-5554 shell settings put global window_animation_scale 0\` had not returned when the 3s boot deadline ran out, see ${join(out, 'emulator.log')}`,
    )
    expect((await device.close())?.closed).toEqual(true)
  })

  test('keeps a hung post-boot command waiting until the boot deadline, longer than one adb read, and then names it', async () => {
    const {out} = fixture({avds: ['thumbjar'], emulator: {settingsHang: true}})
    const boot = COMMAND_READ_SECONDS + 3
    const device = await chooseDevice(
      {boot: true, signal: new AbortController().signal},
      {seconds: {...SECONDS, boot}, platform: 'linux', arch: 'x64'},
    )
    await expect(
      device.start(out, new AbortController().signal, () => {}),
    ).rejects.toThrow(
      `emulator-5554 finished booting, but \`adb -s emulator-5554 shell settings put global window_animation_scale 0\` had not returned when the ${boot}s boot deadline ran out, see ${join(out, 'emulator.log')}`,
    )
    expect((await device.close())?.closed).toEqual(true)
  }, 60_000)

  test('fails the boot naming sys.boot_completed when it never printed 1 by the boot deadline', async () => {
    const {out} = fixture({avds: ['thumbjar'], emulator: {bootReads: 1000}})
    const device = await chooseDevice(
      {boot: true, signal: new AbortController().signal},
      {seconds: {...SECONDS, boot: 3}, platform: 'linux', arch: 'x64'},
    )
    await expect(
      device.start(out, new AbortController().signal, () => {}),
    ).rejects.toThrow(
      `emulator-5554 had not finished booting after 3s: \`getprop sys.boot_completed\` never printed 1, see ${join(out, 'emulator.log')}`,
    )
    expect((await device.close())?.closed).toEqual(true)
  })

  test("adds to emulator.log in out, so a retry's boot keeps the first boot's output", async () => {
    const {out} = fixture({avds: ['thumbjar']})
    writeFileSync(join(out, 'emulator.log'), 'the first boot\n')
    const device = await choose()
    await startAndClose(device, out)
    expect(
      readFileSync(join(out, 'emulator.log'), 'utf8').startsWith(
        'the first boot\n',
      ),
    ).toEqual(true)
  })

  test('leaves the animations of an emulator it did not boot as they are', async () => {
    const {out, calls} = fixture({
      devices: [{serial: 'emulator-5554', state: 'device', avd: 'thumbjar'}],
      avds: ['thumbjar'],
    })
    const device = await choose()
    await startAndClose(device, out)
    expect(calls().filter((line) => line.includes(' shell '))).toEqual([])
  })

  test('closes with SIGTERM on its own process group, and confirms it is gone', async () => {
    const {out, spawned} = fixture({avds: ['thumbjar']})
    const signals: string[] = []
    const device = await choose({
      kill: (pid, signal) => {
        signals.push(`${signal} -${pid}`)
        process.kill(-pid, signal)
      },
    })
    const {closed} = await startAndClose(device, out)
    const pid = spawned()[0]!
    expect({closed, signals, alive: processAlive(pid)}).toEqual({
      closed: {
        closed: true,
        line: `device: closed the thumbjar emulator emulator-5554 (pid ${pid}) with SIGTERM`,
      },
      signals: [`SIGTERM -${pid}`],
      alive: false,
    })
  })

  test('escalates to SIGKILL when the emulator ignores SIGTERM', async () => {
    const {out, spawned} = fixture({
      avds: ['thumbjar'],
      emulator: {onTerm: 'ignore'},
    })
    const signals: string[] = []
    const device = await choose({
      kill: (pid, signal) => {
        signals.push(signal)
        process.kill(-pid, signal)
      },
    })
    const {closed} = await startAndClose(device, out)
    const pid = spawned()[0]!
    expect({closed, signals, alive: processAlive(pid)}).toEqual({
      closed: {
        closed: true,
        line: `device: closed the thumbjar emulator emulator-5554 (pid ${pid}) with SIGKILL, after SIGTERM left it running`,
      },
      signals: ['SIGTERM', 'SIGKILL'],
      alive: false,
    })
  })

  test('reports an emulator that survives every signal as not closed, and signals only the process it spawned', async () => {
    const {out, spawned} = fixture({
      avds: ['thumbjar'],
      emulator: {onTerm: 'ignore'},
    })
    const signalled: number[] = []
    // Swallows every signal, as a process stuck in the kernel would.
    const device = await choose({kill: (pid) => signalled.push(pid)})
    const {closed} = await startAndClose(device, out)
    const pid = spawned()[0]!
    expect({closed, signalled, alive: processAlive(pid)}).toEqual({
      closed: {
        closed: false,
        line: `DEVICE NOT CLOSED: the thumbjar emulator emulator-5554 (pid ${pid}) is still running after SIGTERM, SIGKILL. Stop it yourself, for example with \`kill -KILL -${pid}\`.`,
      },
      signalled: [pid, pid],
      alive: true,
    })
  })

  test('fails naming the AVD, the directory it looked in and how to create it when there is no thumbjar AVD, and boots nothing', async () => {
    const {out, home, calls} = fixture({
      devices: [{serial: 'emulator-5554', state: 'device', avd: 'Pixel_8'}],
      avds: ['Pixel_8'],
    })
    const device = await choose({}, {platform: 'darwin', arch: 'arm64'})
    await expect(
      device.start(out, new AbortController().signal, () => {}),
    ).rejects.toThrow(
      `no device is running and there is no thumbjar AVD to boot: \`emulator -list-avds\` does not list it in ${join(home, '.android', 'avd')}. Create it with \`thumbjar setup android\`, or start a device yourself and set ANDROID_SERIAL.`,
    )
    expect({closed: await device.close(), calls: calls()}).toEqual({
      closed: undefined,
      calls: [
        'adb devices',
        'adb -s emulator-5554 emu avd name',
        'emulator -list-avds',
      ],
    })
  })

  test('boots with the emulator and adb of the Android SDK at ANDROID_HOME, ahead of those on PATH', async () => {
    const {out, calls} = fixture({avds: ['thumbjar'], sdk: 'ANDROID_HOME'})
    const device = await choose()
    expect({
      error: device.error,
      serial: (await startAndClose(device, out)).started.env?.ANDROID_SERIAL,
      calls: [...new Set(calls())],
    }).toEqual({
      error: undefined,
      serial: 'emulator-5554',
      calls: [
        'adb devices',
        'emulator -list-avds',
        'emulator -avd thumbjar -port 5554 -no-snapshot -noaudio -no-boot-anim',
        'adb -s emulator-5554 shell getprop sys.boot_completed',
        'adb -s emulator-5554 shell input keyevent 82',
        'adb -s emulator-5554 shell settings put global window_animation_scale 0',
        'adb -s emulator-5554 shell settings put global transition_animation_scale 0',
        'adb -s emulator-5554 shell settings put global animator_duration_scale 0',
      ],
    })
  })

  test('gives the stages the absolute path of the SDK adb when ANDROID_HOME is relative', async () => {
    const {sdk} = fixture({avds: ['thumbjar'], sdk: 'ANDROID_HOME'})
    vi.stubEnv('ANDROID_HOME', relative(process.cwd(), sdk))
    const device = await choose()
    expect({error: device.error, adb: device.adb}).toEqual({
      error: undefined,
      adb: join(sdk, 'platform-tools', 'adb'),
    })
  })

  test('passes over a directory named like the SDK tool to the one on PATH', async () => {
    const {sdk, calls} = fixture({avds: ['thumbjar']})
    mkdirSync(join(sdk, 'platform-tools', 'adb'), {recursive: true})
    const device = await choose()
    expect({error: device.error, calls: calls()}).toEqual({
      error: undefined,
      calls: ['adb devices'],
    })
  })

  test.each([
    {sdk: 'ANDROID_SDK_ROOT', platform: 'linux'},
    {sdk: 'darwin', platform: 'darwin'},
    {sdk: 'linux', platform: 'linux'},
  ] as const)(
    'finds the Android SDK $sdk on $platform, as thumbjar setup android does',
    async ({sdk, platform}) => {
      const {out, calls} = fixture({avds: ['Pixel_8_API_35'], sdk})
      const device = await choose({}, {platform, arch: 'arm64'})
      await expect(
        device.start(out, new AbortController().signal, () => {}),
      ).rejects.toThrow('there is no thumbjar AVD to boot')
      expect(calls()).toEqual(['adb devices', 'emulator -list-avds'])
    },
  )

  test('fails naming the SDK and PATH when `emulator` is in neither', async () => {
    const {out, sdk} = fixture({avds: false})
    vi.stubEnv('PATH', withoutTool('emulator'))
    const device = await choose()
    await expect(
      device.start(out, new AbortController().signal, () => {}),
    ).rejects.toThrow(
      `no device is running and \`emulator\` is neither in the Android SDK, at ${join(sdk, 'emulator', 'emulator')}, nor on PATH, so thumbjar cannot boot the thumbjar AVD. Install the emulator with \`sdkmanager emulator\`, set ANDROID_HOME to the Android SDK that has it, or start a device yourself and set ANDROID_SERIAL.`,
    )
  })

  test('fails naming the SDK and PATH when `adb` is in neither, and boots nothing', async () => {
    const {sdk, calls} = fixture({avds: ['thumbjar'], adb: false})
    vi.stubEnv('PATH', withoutTool('adb'))
    const device = await choose()
    expect({error: device.error, boots: device.boots, calls: calls()}).toEqual({
      error: `\`adb\` is neither in the Android SDK, at ${join(sdk, 'platform-tools', 'adb')}, nor on PATH, so thumbjar cannot find or boot a device. Install it with \`sdkmanager platform-tools\`, or set ANDROID_HOME to the Android SDK that has it.`,
      boots: false,
      calls: [],
    })
  })

  test('fails with the emulator log when the emulator exits before it booted', async () => {
    const {out} = fixture({avds: ['thumbjar'], emulator: {crash: 1}})
    const device = await choose()
    await expect(
      device.start(out, new AbortController().signal, () => {}),
    ).rejects.toThrow(
      `the thumbjar emulator exited before it finished booting, with status 1. If another emulator took console port 5554 first, run again. Its last lines in ${join(out, 'emulator.log')}:\nFATAL | no system image`,
    )
    expect((await device.close())?.closed).toEqual(true)
  })

  test('without boot, reads nothing and leaves adb its default device', async () => {
    const {out, calls} = fixture({avds: ['thumbjar']})
    const device = await choose({boot: false})
    expect({
      notes: device.notes,
      ...(await startAndClose(device, out)),
      calls: calls(),
    }).toEqual({
      notes: [],
      started: {},
      progress: [],
      closed: undefined,
      calls: [],
    })
  })
})
