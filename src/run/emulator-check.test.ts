import {spawnSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, onTestFinished, test} from 'vitest'
import {emulatorMismatch} from './emulator-check.ts'

// The fields of `emulator/source.properties` once build 16428233 was unpacked over the latest emulator.
const pinned = 'Pkg.UserSrc=false\nPkg.Revision=37.2.12\nPkg.BuildId=16428233\n'

describe(emulatorMismatch.name, () => {
  test('accepts the pinned build', () => {
    expect(emulatorMismatch(pinned, '16428233')).toEqual(undefined)
  })

  test('accepts spaces around the build', () => {
    expect(
      emulatorMismatch(
        'Pkg.Revision = 37.2.12\nPkg.BuildId = 16428233 \n',
        '16428233',
      ),
    ).toEqual(undefined)
  })

  test('names the build and version it found instead of the pin', () => {
    expect(
      emulatorMismatch(
        pinned.replace('37.2.12', '37.2.13').replace('16428233', '16740729'),
        '16428233',
      ),
    ).toEqual(
      'the emulator is build 16740729 (version 37.2.13), not the pinned build 16428233',
    )
  })

  test('names a build found without a version', () => {
    expect(emulatorMismatch('Pkg.BuildId=16740729\n', '16428233')).toEqual(
      'the emulator is build 16740729, not the pinned build 16428233',
    )
  })

  test('rejects properties that name no build, even with the pinned version', () => {
    expect([
      emulatorMismatch('Pkg.Revision=37.2.12\n', '16428233'),
      emulatorMismatch('Pkg.BuildId=\n', '16428233'),
      emulatorMismatch('', '16428233'),
    ]).toEqual([
      'emulator/source.properties names no build',
      'emulator/source.properties names no build',
      'emulator/source.properties names no build',
    ])
  })

  test('rejects an SDK without the properties file', () => {
    expect(emulatorMismatch(undefined, '16428233')).toEqual(
      'the SDK has no emulator/source.properties',
    )
  })

  test('never matches a build that only starts with the pin', () => {
    expect(emulatorMismatch('Pkg.BuildId=164282330\n', '16428233')).toEqual(
      'the emulator is build 164282330, not the pinned build 16428233',
    )
  })
})

describe('thumbjar ci android check-emulator', () => {
  /** Runs the command on an SDK whose emulator reports `build`, or has no emulator when it is `undefined`. */
  function check(build: string | undefined, args: string[]) {
    const sdk = mkdtempSync(join(tmpdir(), 'thumbjar-check-emulator-'))
    onTestFinished(() => rmSync(sdk, {recursive: true, force: true}))
    if (build !== undefined) {
      mkdirSync(join(sdk, 'emulator'))
      writeFileSync(
        join(sdk, 'emulator/source.properties'),
        `Pkg.Revision=37.2.12\nPkg.BuildId=${build}\n`,
      )
    }
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../bin.ts', import.meta.url)),
        'ci',
        'android',
        'check-emulator',
        ...args,
      ],
      {
        env: {...process.env, ANDROID_HOME: sdk},
        encoding: 'utf8',
        timeout: 20_000,
      },
    )
    return {
      status: result.status,
      stdout: result.stdout.replaceAll(sdk, '<sdk>'),
    }
  }

  test('checks against the build the installed thumbjar pins, the one `thumbjar setup` installs, without --build', () => {
    expect([
      check('16428233', []),
      check('16740729', []),
      check(undefined, []),
    ]).toEqual([
      {
        status: 0,
        stdout:
          'EMULATOR_CHECKED: <sdk>/emulator/source.properties names the pinned build 16428233\n',
      },
      {
        status: 1,
        stdout:
          'EMULATOR_NOT_PINNED: the emulator is build 16740729 (version 37.2.12), not the pinned build 16428233\n',
      },
      {
        status: 1,
        stdout:
          'EMULATOR_NOT_PINNED: the SDK has no emulator/source.properties\n',
      },
    ])
  })

  test('still checks against a --build it is given', () => {
    expect(check('16740729', ['--build', '16740729'])).toEqual({
      status: 0,
      stdout:
        'EMULATOR_CHECKED: <sdk>/emulator/source.properties names the pinned build 16740729\n',
    })
  })
})
