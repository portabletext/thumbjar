import {spawnSync} from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, test} from 'vitest'
import {UiObjectNotFoundError, type SelectorFields} from '../device/u2.ts'
import {parseXml} from '../gboard/hierarchy.ts'
import {
  japaneseQwertyOnly,
  openJapaneseLayouts,
} from './open-japanese-layouts.ts'

describe(openJapaneseLayouts.name, () => {
  test('rejects when two row taps leave the search screen open', async () => {
    const device = fakeDevice(Infinity)
    const snapshots: string[] = []

    await expect(
      openJapaneseLayouts(device, (name) => {
        snapshots.push(name)
        return Promise.resolve()
      }),
    ).rejects.toThrow(
      'the Japanese layouts screen did not open after tapping the Japanese row',
    )
    expect(device.rowTaps).toEqual(2)
    expect(snapshots).toEqual(['layouts-missing'])
  })

  test('opens the layouts screen on the second row tap', async () => {
    const device = fakeDevice(2)
    const snapshots: string[] = []

    await expect(
      openJapaneseLayouts(device, (name) => {
        snapshots.push(name)
        return Promise.resolve()
      }),
    ).resolves.toEqual(undefined)
    expect(device.rowTaps).toEqual(2)
    expect(snapshots).toEqual([])
  })

  test('continues when the layouts screen opens before the second row tap resolves', async () => {
    const device = fakeDevice(
      2,
      false,
      new UiObjectNotFoundError('row is gone'),
    )
    const snapshots: string[] = []

    await expect(
      openJapaneseLayouts(device, (name) => {
        snapshots.push(name)
        return Promise.resolve()
      }),
    ).resolves.toEqual(undefined)
    expect(device.rowTaps).toEqual(1)
    expect(device.rowClickTimeouts).toEqual([undefined, 1])
    expect(snapshots).toEqual([])
  })

  test('rethrows other errors from the second row tap', async () => {
    const error = new Error('device disconnected')
    const device = fakeDevice(2, false, error)
    const snapshots: string[] = []

    await expect(
      openJapaneseLayouts(device, (name) => {
        snapshots.push(name)
        return Promise.resolve()
      }),
    ).rejects.toEqual(error)
    expect(snapshots).toEqual([])
  })

  test('opens the layouts screen on the first row tap', async () => {
    const device = fakeDevice(1)
    const snapshots: string[] = []

    await expect(
      openJapaneseLayouts(device, (name) => {
        snapshots.push(name)
        return Promise.resolve()
      }),
    ).resolves.toEqual(undefined)
    expect(device.rowTaps).toEqual(1)
    expect(snapshots).toEqual([])
  })

  test('leaves unrecognized layout labels to the existing layout check', async () => {
    const device = fakeDevice(1, true)
    const snapshots: string[] = []

    await expect(
      openJapaneseLayouts(device, (name) => {
        snapshots.push(name)
        return Promise.resolve()
      }),
    ).resolves.toEqual(undefined)
    expect(device.rowTaps).toEqual(1)
    expect(snapshots).toEqual([])
  })
})

describe(japaneseQwertyOnly.name, () => {
  // Gboard's enabled subtypes as `dumpsys input_method` lists them, from an emulator a run had set up.
  const setUp = [
    '          rank=0 item=ImeSubtypeListItem{mImeName=Gboard mSubtypeName=English (US) mSubtypeIndex=144 mIsSystemLocale=false mIsSystemLanguage=false}',
    '          rank=1 item=ImeSubtypeListItem{mImeName=Gboard mSubtypeName=日本語（QWERTY） mSubtypeIndex=145 mIsSystemLocale=false mIsSystemLanguage=false}',
    '            i=0 item=ImeSubtypeListItem{mImeName=Gboard mSubtypeName=English (US) mSubtypeIndex=144 mIsSystemLocale=false mIsSystemLanguage=false}',
    '            i=1 item=ImeSubtypeListItem{mImeName=Gboard mSubtypeName=日本語（QWERTY） mSubtypeIndex=145 mIsSystemLocale=false mIsSystemLanguage=false}',
    '      mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@b16ade3b',
  ].join('\n')

  test('is true on an emulator whose only Japanese layout is QWERTY', () => {
    expect(japaneseQwertyOnly(setUp)).toEqual(true)
  })

  test('is false on a fresh emulator with English only', () => {
    expect(
      japaneseQwertyOnly(
        setUp
          .split('\n')
          .filter((line) => !line.includes('日本語'))
          .join('\n'),
      ),
    ).toEqual(false)
  })

  test('is false while another Japanese layout is enabled beside QWERTY', () => {
    expect(
      japaneseQwertyOnly(
        `${setUp}\n            i=2 item=ImeSubtypeListItem{mImeName=Gboard mSubtypeName=日本語（12 キー） mSubtypeIndex=146 mIsSystemLocale=false mIsSystemLanguage=false}`,
      ),
    ).toEqual(false)
  })

  test('is false when only another Japanese layout is enabled', () => {
    expect(japaneseQwertyOnly(setUp.replaceAll('QWERTY', '12 キー'))).toEqual(
      false,
    )
  })

  test('lets setup-ja.ts leave an emulator that is already set up alone', () => {
    const directory = mkdtempSync(join(tmpdir(), 'thumbjar-setup-ja-'))
    try {
      const bin = join(directory, 'bin')
      mkdirSync(bin)
      writeFileSync(join(directory, 'dumpsys.txt'), setUp)
      // Any other adb call, such as opening Gboard's settings, fails the run.
      writeFileSync(
        join(bin, 'adb'),
        `#!/usr/bin/env bash
case "$*" in
  "shell dumpsys input_method") cat ${JSON.stringify(join(directory, 'dumpsys.txt'))} ;;
  *) echo "unexpected adb $*" >&2; exit 1 ;;
esac
`,
      )
      chmodSync(join(bin, 'adb'), 0o755)
      const result = spawnSync(
        process.execPath,
        [fileURLToPath(new URL('setup-ja.ts', import.meta.url)), directory],
        {
          cwd: directory,
          encoding: 'utf8',
          env: {...process.env, PATH: `${bin}:${process.env.PATH}`},
          timeout: 30_000,
        },
      )

      expect({
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr.split('\n')[0],
      }).toEqual({
        status: 0,
        stdout: 'JA_SETUP already set up\n',
        stderr: '',
      })
    } finally {
      rmSync(directory, {recursive: true, force: true})
    }
  })
})

function fakeDevice(
  opensAfter: number,
  unknownLabels = false,
  secondClickError?: Error,
) {
  const search = readFileSync(
    new URL('../fixtures/ja-search-japanese.xml', import.meta.url),
    'utf8',
  )
  const layouts = readFileSync(
    new URL('../fixtures/ja-layouts.xml', import.meta.url),
    'utf8',
  )
  const rowClickTimeouts: Array<number | undefined> = []
  const device = {
    rowTaps: 0,
    rowClickTimeouts,
    layoutsOpened: false,
    find(fields: SelectorFields) {
      const exists = () =>
        Promise.resolve(
          parseXml(
            device.layoutsOpened || device.rowTaps >= opensAfter
              ? unknownLabels
                ? layouts.replace('12 キー', 'Kana')
                : layouts
              : search,
          ).some(
            ({attrs}) =>
              (!fields.resourceId ||
                attrs['resource-id'] === fields.resourceId) &&
              (typeof fields.textMatches !== 'string' ||
                new RegExp(fields.textMatches).test(attrs.text ?? '')) &&
              (typeof fields.descriptionMatches !== 'string' ||
                new RegExp(fields.descriptionMatches).test(
                  attrs['content-desc'] ?? '',
                )),
          ),
        )
      return {
        exists,
        wait: exists,
        click: async (timeout?: number) => {
          if (fields.resourceId === 'android:id/title') {
            device.rowClickTimeouts.push(timeout)
            if (device.rowClickTimeouts.length === 2 && secondClickError) {
              device.layoutsOpened = true
              throw secondClickError
            }
          }
          if (!(await exists())) {
            throw new Error('cannot tap a missing node')
          }
          if (fields.resourceId === 'android:id/title') {
            device.rowTaps++
          }
        },
      }
    },
  }
  return device
}
