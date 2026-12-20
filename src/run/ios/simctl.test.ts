import {describe, expect, test} from 'vitest'
import type {execute} from '../../process.ts'
import {
  chooseSimulator,
  deviceTypeName,
  iosVersion,
  listSimulators,
  runtimeBuild,
} from './simctl.ts'

/** `xcrun simctl list devices -j` as macOS 15 with Xcode 16.4 answered it, cut to the devices that matter. */
const LISTED = {
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-4': [
      {
        name: 'iPhone 16 Pro',
        udid: 'AAAA1111-0000-0000-0000-000000000001',
        state: 'Shutdown',
        isAvailable: true,
      },
      {
        name: 'thumbjar',
        udid: 'AAAA1111-0000-0000-0000-000000000002',
        state: 'Shutdown',
        isAvailable: true,
      },
    ],
    'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [
      {
        name: 'thumbjar',
        udid: 'BBBB2222-0000-0000-0000-000000000003',
        state: 'Booted',
        isAvailable: true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      },
    ],
    'com.apple.CoreSimulator.SimRuntime.watchOS-11-4': [
      {
        name: 'Apple Watch Series 10 (46mm)',
        udid: 'CCCC3333-0000-0000-0000-000000000004',
        state: 'Shutdown',
        isAvailable: true,
      },
    ],
  },
}

describe(iosVersion.name, () => {
  test('reads the iOS version of a runtime, and passes over every other platform', () => {
    expect([
      iosVersion('com.apple.CoreSimulator.SimRuntime.iOS-26-2'),
      iosVersion('com.apple.CoreSimulator.SimRuntime.iOS-18'),
      iosVersion('com.apple.CoreSimulator.SimRuntime.watchOS-11-4'),
      iosVersion('com.apple.CoreSimulator.SimRuntime.tvOS-18-4'),
    ]).toEqual(['26.2', '18', undefined, undefined])
  })
})

describe(listSimulators.name, () => {
  test('lists the iOS simulators with their version, newest runtime first, leaving the other platforms out', async () => {
    expect(await listSimulators(simctl(LISTED), signal())).toEqual([
      {
        udid: 'BBBB2222-0000-0000-0000-000000000003',
        name: 'thumbjar',
        state: 'Booted',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-2',
        version: '26.2',
      },
      {
        udid: 'AAAA1111-0000-0000-0000-000000000001',
        name: 'iPhone 16 Pro',
        state: 'Shutdown',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-4',
        version: '18.4',
      },
      {
        udid: 'AAAA1111-0000-0000-0000-000000000002',
        name: 'thumbjar',
        state: 'Shutdown',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-4',
        version: '18.4',
      },
    ])
  })

  test('says so when simctl fails, and when it answers something that is not a device list', async () => {
    const failing: typeof execute = () =>
      Promise.resolve({
        status: 72,
        stdout: '',
        stderr: 'xcrun: error: unable to find utility "simctl"',
      })
    const garbage: typeof execute = () =>
      Promise.resolve({status: 0, stdout: 'not json', stderr: ''})
    await expect(listSimulators(failing, signal())).rejects.toThrow(
      '`xcrun simctl list devices -j` exited with status 72: xcrun: error: unable to find utility "simctl"',
    )
    await expect(listSimulators(garbage, signal())).rejects.toThrow(
      '`xcrun simctl list devices -j` did not answer JSON',
    )
  })
})

/**
 * `xcrun simctl list runtimes -j`, cut to the fields thumbjar reads, with the versions and builds a macOS runner's
 * `xcrun simctl list runtimes` printed: `iOS 26.1 (26.1 - 23B86)`, `iOS 26.2 (26.2 - 23C54)`, `tvOS 26.2 (26.2 - 23K51)`.
 */
const RUNTIMES = JSON.stringify({
  runtimes: [
    {
      buildversion: '23B86',
      platform: 'iOS',
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-1',
      version: '26.1',
      name: 'iOS 26.1',
    },
    {
      buildversion: '23C54',
      platform: 'iOS',
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-2',
      version: '26.2',
      name: 'iOS 26.2',
    },
    {
      buildversion: '23K51',
      platform: 'tvOS',
      identifier: 'com.apple.CoreSimulator.SimRuntime.tvOS-26-2',
      version: '26.2',
      name: 'tvOS 26.2',
    },
  ],
})

describe(runtimeBuild.name, () => {
  test("names the build of the simulator's own runtime", () => {
    expect(
      runtimeBuild(RUNTIMES, 'com.apple.CoreSimulator.SimRuntime.iOS-26-2'),
    ).toBe('23C54')
  })

  test('names none for a runtime it does not list, or an answer that is not JSON', () => {
    expect({
      unlisted: runtimeBuild(
        RUNTIMES,
        'com.apple.CoreSimulator.SimRuntime.iOS-18-4',
      ),
      garbage: runtimeBuild(
        'not json',
        'com.apple.CoreSimulator.SimRuntime.iOS-26-2',
      ),
    }).toEqual({unlisted: undefined, garbage: undefined})
  })
})

describe(deviceTypeName.name, () => {
  const types = JSON.stringify({
    devicetypes: [
      {
        productFamily: 'iPhone',
        identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
        name: 'iPhone 17 Pro',
      },
      {
        productFamily: 'iPhone',
        identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        name: 'iPhone 17',
      },
    ],
  })

  test('names the device type the simulator was created on', () => {
    expect({
      iPhone17: deviceTypeName(
        types,
        'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
      ),
      unlisted: deviceTypeName(
        types,
        'com.apple.CoreSimulator.SimDeviceType.iPad-Air-11-inch-M3',
      ),
    }).toEqual({iPhone17: 'iPhone 17', unlisted: undefined})
  })
})

describe(chooseSimulator.name, () => {
  test('chooses the newest thumbjar-tablet or gives its setup command', async () => {
    const devices = (await listSimulators(simctl(LISTED), signal())).map(
      (device) => ({...device, name: 'thumbjar-tablet'}),
    )
    expect(chooseSimulator(devices, undefined, 'tablet')).toEqual({
      simulator: devices[0],
      note: expect.stringContaining('thumbjar-tablet'),
    })
    expect(chooseSimulator([], undefined, 'tablet')).toEqual({
      error: expect.stringContaining('thumbjar setup ios --tablet'),
    })
  })

  test('uses the simulator THUMBJAR_IOS_UDID names, booted or not', async () => {
    const simulators = await listSimulators(simctl(LISTED), signal())
    expect(
      chooseSimulator(simulators, 'AAAA1111-0000-0000-0000-000000000001'),
    ).toEqual({
      simulator: simulators[1],
      note: 'device: iPhone 16 Pro AAAA1111-0000-0000-0000-000000000001 on iOS 18.4, from THUMBJAR_IOS_UDID',
    })
  })

  test('fails when THUMBJAR_IOS_UDID names a simulator simctl does not list', async () => {
    const simulators = await listSimulators(simctl(LISTED), signal())
    expect(chooseSimulator(simulators, 'DDDD4444')).toEqual({
      error:
        'THUMBJAR_IOS_UDID is DDDD4444, but `xcrun simctl list devices` does not list a simulator with that UDID. Check it with `xcrun simctl list devices`, or unset THUMBJAR_IOS_UDID to use the thumbjar simulator.',
    })
  })

  test('otherwise takes the thumbjar simulator on the newest runtime, and says there was more than one', async () => {
    const simulators = await listSimulators(simctl(LISTED), signal())
    expect(chooseSimulator(simulators, undefined)).toEqual({
      simulator: simulators[0],
      note: 'device: 2 simulators are named thumbjar (BBBB2222-0000-0000-0000-000000000003 on iOS 26.2, AAAA1111-0000-0000-0000-000000000002 on iOS 18.4), using the newest runtime’s, BBBB2222-0000-0000-0000-000000000003'.replace(
        '’',
        "'",
      ),
    })
  })

  test('names the one thumbjar simulator plainly when there is only one', async () => {
    const simulators = await listSimulators(
      simctl({
        devices: {
          'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [
            {name: 'thumbjar', udid: 'BBBB2222', state: 'Shutdown'},
          ],
        },
      }),
      signal(),
    )
    expect(chooseSimulator(simulators, undefined)).toEqual({
      simulator: simulators[0],
      note: 'device: the thumbjar simulator BBBB2222 on iOS 26.2',
    })
  })

  test('tells the user to run thumbjar setup when there is no thumbjar simulator and no THUMBJAR_IOS_UDID', async () => {
    const simulators = await listSimulators(
      simctl({
        devices: {
          'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [
            {name: 'iPhone 17 Pro', udid: 'EEEE5555', state: 'Shutdown'},
          ],
        },
      }),
      signal(),
    )
    expect(chooseSimulator(simulators, undefined)).toEqual({
      error:
        'no simulator named thumbjar and no THUMBJAR_IOS_UDID, so thumbjar has no simulator to run on. Create it with `thumbjar setup ios`, or set THUMBJAR_IOS_UDID to a simulator of your own from `xcrun simctl list devices`.',
    })
  })
})

function simctl(listed: unknown): typeof execute {
  return (command, args) => {
    expect([command, ...args]).toEqual([
      '/usr/bin/xcrun',
      'simctl',
      'list',
      'devices',
      '-j',
    ])
    return Promise.resolve({
      status: 0,
      stdout: JSON.stringify(listed),
      stderr: '',
    })
  }
}

function signal() {
  return AbortSignal.timeout(20_000)
}
