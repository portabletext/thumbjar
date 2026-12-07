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
import {openJapaneseLayouts} from './open-japanese-layouts.ts'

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

test('lets setup-ja.ts leave an emulator that is already set up alone', () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-setup-ja-'))
  try {
    const bin = join(directory, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(directory, 'dumpsys.txt'),
      [
        'mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@14',
        'mSubtypeNameOverride=English (US) mSubtypeLanguageTag=en-US mSubtypeHashCode=10',
        'mSubtypeNameOverride=日本語（QWERTY） mSubtypeLanguageTag=ja-JP mSubtypeHashCode=20',
      ].join('\n'),
    )
    // Any other adb call, such as opening Gboard's settings, fails the run.
    writeFileSync(
      join(bin, 'adb'),
      `#!/usr/bin/env bash
case "$*" in
  "shell settings get secure enabled_input_methods") echo "com.google.android.inputmethod.latin/.LatinIME;10;20" ;;
  "shell ime set com.google.android.inputmethod.latin/.LatinIME"|"shell settings put secure selected_input_method_subtype 20") ;;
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
    expect(
      JSON.parse(readFileSync(join(directory, 'gboard-layout.json'), 'utf8')),
    ).toEqual({
      keyboard: 'ja-JP',
      hash: '20',
    })
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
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

test('matches the selected subtype rather than an enabled subtype in recorded dumpsys output', async () => {
  const {currentSubtype, matchesKeyboard, subtypeTag} =
    await import('../gboard/subtype.ts')
  // Gboard after the Russian probe switched from English to Russian.
  const dump = [
    'mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@9442b7f9',
    'mSubtypeNameOverride= mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType= mSubtypeId=0 mSubtypeLocale=ru_RU mSubtypeLanguageTag= mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=false mSubtypeHashCode=-988987337',
    'mSubtypeNameOverride=English (US) mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType=qwerty mSubtypeId=1594443099 mSubtypeLocale=en_US mSubtypeLanguageTag=en-US mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=true mSubtypeHashCode=1594443099',
    'mSubtypeNameOverride=Русский (Россия) mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType= mSubtypeId=-1807566855 mSubtypeLocale=ru_RU mSubtypeLanguageTag=ru-RU mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=false mSubtypeHashCode=-1807566855',
  ].join('\n')
  const selected = subtypeTag(dump, currentSubtype(dump)!)
  expect(matchesKeyboard(selected, 'ru-RU')).toBe(true)
  expect(matchesKeyboard(selected, 'ru-BY')).toBe(false)
  expect(matchesKeyboard(selected, 'en-US')).toBe(false)

  const beforeSwitch = dump.replace('@9442b7f9', '@5f09455b')
  expect(subtypeTag(beforeSwitch, currentSubtype(beforeSwitch)!)).toBe('en-US')
  expect(subtypeTag(dump, '-988987337')).toBe('ru-RU')
  expect(subtypeTag(dump, '159444309')).toBeUndefined()
})

test.each(['zh-CN-#Hans', 'sr-RS-#Latn'])(
  'treats the unparseable device subtype %s as a non-match',
  async (tag) => {
    const {matchesKeyboard} = await import('../gboard/subtype.ts')
    expect(matchesKeyboard(tag, 'ru-RU')).toBe(false)
  },
)

test.each([
  ['zh_CN_#Hans', 'zh-Hans-CN'],
  ['sr_RS_#Latn', 'sr-Latn-RS'],
])(
  'normalizes the Android subtype locale %s to %s',
  async (locale, keyboard) => {
    const {matchesKeyboard, subtypeTag} = await import('../gboard/subtype.ts')
    const tag = subtypeTag(
      `mSubtypeLocale=${locale} mSubtypeLanguageTag= mSubtypeHashCode=42`,
      '42',
    )
    expect(tag).toBe(keyboard)
    expect(matchesKeyboard(tag, keyboard)).toBe(true)
  },
)

test('matches a bare subtype language only in its likely region', async () => {
  const {matchesKeyboard} = await import('../gboard/subtype.ts')
  expect(matchesKeyboard('ru', 'ru-RU')).toBe(true)
  expect(matchesKeyboard('ru', 'ru-UA')).toBe(false)
  expect(matchesKeyboard('ru-UA', 'ru-RU')).toBe(false)
  expect(matchesKeyboard('ru-RU', 'ru')).toBe(false)
})

test('uses the Gboard default or selects a named layout and lists unknown choices', async () => {
  const {chooseLayout} = await import('../gboard/subtype.ts')
  const tiles = [
    {name: 'Русский', selected: true},
    {name: 'Студенческая раскладка', selected: false},
  ]
  expect(chooseLayout('ru-RU', tiles)).toBe('Русский')
  expect(chooseLayout('ru-RU', tiles, 'студенческая раскладка')).toBe(
    'Студенческая раскладка',
  )
  expect(() => chooseLayout('ru-RU', tiles, 'QWERTY')).toThrow(
    /Русский, Студенческая раскладка/,
  )
})
