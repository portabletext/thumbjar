import {spawnSync} from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, test} from 'vitest'

const cli = fileURLToPath(new URL('dictionary.ts', import.meta.url))

describe('dictionary.ts', () => {
  test('answers a call without its arguments with a `DICTIONARY FAILED:` line naming its usage, the line `prepare.sh` quotes', () => {
    const result = spawnSync(process.execPath, [cli], {encoding: 'utf8'})

    expect({status: result.status, stderr: result.stderr}).toEqual({
      status: 1,
      stderr:
        'DICTIONARY FAILED: usage: node dist/prepare/dictionary.js wait <outdir> <booted> | reload <outdir> <booted> <page url> | check <outdir> <page url> [marker]\n',
    })
  })
})

describe('dictionary.ts wait', () => {
  test('exits 3 at once for a boot whose Gboard could not map its dictionary file, with the cause and the fix, so CI retries on a fresh emulator', () => {
    expect(
      waitOnDevice({
        deviceBootId: '7c1e9a52-3b4d-4f6a-9e21-0d8c5b7a4f13',
        capture: 'boot-logcat-mmap-failure.txt',
        booted: 1796246510,
        deviceTime: 1796246550,
      }),
    ).toEqual({
      status: 3,
      reason:
        "DICTIONARY FAILED: Gboard's Japanese dictionary file is broken: Gboard could not map `mozcdata-24.20241006.9.data` into memory, it logged `data_loader.cc` `Failed to load data [Status::MMAP_FAILURE(4)]`, so it types Japanese without the dictionary and never offers kanji. Gboard keeps the broken file and fails on it again on every boot. Clear Gboard's data with `adb shell pm clear com.google.android.inputmethod.latin`, then run again, so thumbjar sets up the Japanese keyboard again and Gboard downloads the dictionary afresh.",
    })
  })

  test('exits 3 for the recorded boot whose Gboard never loaded the dictionary, with the reason `prepare.sh` quotes', () => {
    expect(
      waitOnDevice({deviceBootId: '62cd1ade-9b02-4723-ba9e-2749dda3d074'}),
    ).toEqual({
      status: 3,
      reason:
        "DICTIONARY FAILED: Gboard's Japanese dictionary never loaded on this boot: Gboard 15.1.08.726012951-preload-x86_64 logged no `data_loader.cc` `New data is loaded` line for a `mozcdata-<version>.data` file within 360s of boot. It logged `Fallback to minimal engine`, and 2 downloads of `__MOZCPACK_mozcmain_ja_JP` were cancelled. The capture may also lack the line: the main buffer had dropped 2865 of its 9812 lines by the capture's first dump, so the capture may lack lines from boot on, its oldest kept line is from 26.9s after boot, so a load before then would not show.",
    })
  })

  test('exits 1 for a capture that cannot show the load, a capture of another boot', () => {
    expect(
      waitOnDevice({deviceBootId: 'a0d6c1b9-0000-4000-8000-000000000000'}),
    ).toEqual({
      status: 1,
      reason:
        'DICTIONARY FAILED: the boot capture cannot show whether Gboard loaded its Japanese dictionary: the capture is of boot 62cd1ade-9b02-4723-ba9e-2749dda3d074, the device runs boot a0d6c1b9-0000-4000-8000-000000000000',
    })
  })
})

/**
 * Runs `dictionary.ts wait` on `capture`, by default the capture of a real CI boot whose Gboard never loaded
 * the dictionary, long past its deadline, against a fake `adb` that answers with `deviceBootId`, the device
 * time `deviceTime`, the capture's last unless given, and the boot's Gboard version. `booted` is when the
 * emulator came online, host time. Returns the exit status and the first line on stderr.
 */
function waitOnDevice({
  deviceBootId,
  capture = 'boot-logcat-never-loaded.txt',
  booted = 1000000000,
  deviceTime = 1793515368,
}: {
  deviceBootId: string
  capture?: string
  booted?: number
  deviceTime?: number
}) {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-dictionary-'))
  try {
    const bin = join(directory, 'bin')
    const out = join(directory, 'out')
    mkdirSync(bin)
    mkdirSync(out)
    copyFileSync(
      fileURLToPath(new URL(`../fixtures/${capture}`, import.meta.url)),
      join(out, 'boot-logcat.txt'),
    )
    writeFileSync(
      join(bin, 'adb'),
      `#!/usr/bin/env bash
case "$*" in
  "shell cat /proc/sys/kernel/random/boot_id") echo ${deviceBootId} ;;
  "shell date +%s") echo ${deviceTime} ;;
  "shell dumpsys package com.google.android.inputmethod.latin") echo '    versionName=15.1.08.726012951-preload-x86_64' ;;
  *) exit 1 ;;
esac
`,
    )
    chmodSync(join(bin, 'adb'), 0o755)
    const result = spawnSync(
      process.execPath,
      [cli, 'wait', out, String(booted)],
      {
        encoding: 'utf8',
        env: {...process.env, PATH: `${bin}:${process.env.PATH}`},
        // A wait that missed the failure would poll until its deadline, minutes from now.
        timeout: 30_000,
      },
    )
    return {status: result.status, reason: result.stderr.split('\n')[0]}
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
}
