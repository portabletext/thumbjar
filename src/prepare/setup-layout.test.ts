import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, test, vi} from 'vitest'
import {adb, adbPassthrough} from '../device/adb.ts'
import {Device} from '../device/u2.ts'
import {GBOARD, selectGboardSubtype} from '../gboard/subtype.ts'
import {setupLayout} from './setup-layout.ts'

vi.mock(import('../device/adb.ts'), async (original) => ({
  ...(await original()),
  adb: vi.fn(),
  adbPassthrough: vi.fn(),
}))
vi.mock(import('../device/util.ts'), async (original) => ({
  ...(await original()),
  sleep: vi.fn(),
}))

test('waits for Android to report the selected Japanese subtype', async () => {
  let reads = 0
  vi.mocked(adb).mockImplementation((args) => {
    if (!args.includes('dumpsys')) {
      return Promise.resolve('')
    }
    reads++
    return Promise.resolve(
      [
        `mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@${reads < 3 ? '5f09455b' : 'b16ade3b'}`,
        'mSubtypeLanguageTag=en-US mSubtypeHashCode=1594443099',
        'mSubtypeLanguageTag=ja-JP mSubtypeHashCode=-1318396357',
      ].join('\n'),
    )
  })

  await selectGboardSubtype(
    `${GBOARD}/.LatinIME`,
    'ja-JP',
    '-1318396357',
    performance.now() + 1_000,
  )
  expect(reads).toBe(3)
})

const GBOARD_IME = `${GBOARD}/com.android.inputmethod.latin.LatinIME`
const VOICE_IME =
  'com.google.android.tts/com.google.android.apps.speech.tts.googletts.settings.asr.voiceime.VoiceInputMethodService'

// Records are from a scratch emulator on Gboard 15.1.08 (Input Methods section of dumpsys input_method).
const manifestJa =
  'mSubtypeNameOverride= mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType= mSubtypeId=0 mSubtypeLocale=ja_JP mSubtypeLanguageTag= mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=false mSubtypeHashCode=1061519467'
const english =
  'mSubtypeNameOverride=English (US) mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType=qwerty mSubtypeId=1594443099 mSubtypeLocale=en_US mSubtypeLanguageTag=en-US mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=true mSubtypeHashCode=1594443099'
const japaneseQwerty =
  'mSubtypeNameOverride=日本語（QWERTY） mLayoutLabelNonLocalized= mPkLanguageTag=ja-Latn-JP mPkLayoutType=extended mSubtypeId=-1318396357 mSubtypeLocale=ja_JP mSubtypeLanguageTag=ja-JP mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=false mSubtypeHashCode=-1318396357'

// Same nesting as the dump: InputMethod header, mId line, subtype array, records.
function inputMethod(component: string, records: string[]) {
  return [
    '      InputMethod #0:',
    `        mId=${component} mSettingsActivityName=null`,
    `        InputMethodSubtype array: count=${records.length}`,
    ...records.flatMap((record, index) => [
      `          InputMethodSubtype #${index}:`,
      `            ${record}`,
    ]),
  ].join('\n')
}

// Android with Gboard's registered subtypes in `dump` and `enabled` as the setting.
function android(enabled: string, dump: string) {
  const state = {enabled, selected: undefined as string | undefined, puts: 0}
  vi.mocked(adb).mockImplementation((args) => {
    if (args.includes('enabled_input_methods')) {
      if (args.includes('put')) {
        state.enabled = args.at(-1)!.replace(/^'|'$/g, '')
        state.puts++
      }
      return Promise.resolve(state.enabled)
    }
    if (
      args.includes('selected_input_method_subtype') &&
      args.includes('put')
    ) {
      state.selected = args.at(-1)
    }
    if (args.includes('dumpsys')) {
      const hash = state.selected ?? '1594443099'
      return Promise.resolve(
        `mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@${(Number(hash) >>> 0).toString(16)}\n${dump}`,
      )
    }
    return Promise.resolve('')
  })
  return state
}

test('Japanese setup enables the QWERTY subtype Gboard registered but Android has not enabled', async () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
  const settings = vi
    .spyOn(Device, 'connect')
    .mockRejectedValue(new Error('opened the Add keyboard UI'))
  const addJapanese = vi.fn()
  const state = android(
    `${GBOARD_IME};1594443099:${VOICE_IME}`,
    inputMethod(GBOARD_IME, [manifestJa, english, japaneseQwerty]),
  )
  try {
    await setupLayout('ja-JP', 'qwerty', out, addJapanese)

    expect(state.enabled).toBe(
      `${GBOARD_IME};-1318396357;1594443099:${VOICE_IME}`,
    )
    expect(state.selected).toBe('-1318396357')
    expect(addJapanese).not.toHaveBeenCalled()
    expect(settings).not.toHaveBeenCalled()
    expect(
      JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8')),
    ).toEqual({keyboard: 'ja-JP', layout: 'qwerty', hash: '-1318396357'})
  } finally {
    settings.mockRestore()
    rmSync(out, {recursive: true, force: true})
  }
})

test('Japanese setup keeps romaji QWERTY and English for dictionary prep', async () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
  const settings = vi.spyOn(Device, 'connect')
  try {
    let enabled = `${GBOARD}/.LatinIME;10;20;30`
    vi.mocked(adb).mockImplementation((args) => {
      if (args.includes('enabled_input_methods') && args.includes('put')) {
        enabled = args.at(-1)!.replace(/^'|'$/g, '')
      }
      return Promise.resolve(
        args.includes('enabled_input_methods')
          ? enabled
          : [
              'mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@a',
              'mSubtypeNameOverride=日本語（QWERTY） mLayoutLabelNonLocalized= mSubtypeLanguageTag=ja-JP mSubtypeHashCode=10',
              'mSubtypeNameOverride=English (US) mLayoutLabelNonLocalized= mSubtypeLanguageTag=en-US mSubtypeHashCode=20',
              'mSubtypeLanguageTag=ru-RU mSubtypeHashCode=30',
            ].join('\n'),
      )
    })
    await setupLayout('ja-JP', 'qwerty', out)

    expect(
      JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8')),
    ).toEqual({
      keyboard: 'ja-JP',
      layout: 'qwerty',
      hash: '10',
    })
    expect(enabled).toBe(`${GBOARD}/.LatinIME;10;20`)
    expect(settings).not.toHaveBeenCalled()
  } finally {
    settings.mockRestore()
    rmSync(out, {recursive: true, force: true})
  }
})

test('reuses a named Russian default from the Languages screen', async () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
  const hash = '-1807566855'
  const dump = [
    'mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@9442b7f9',
    // Russian device probe, dumpsys-01-after-add.txt.
    'mSubtypeNameOverride=Русский (Россия) mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType= mSubtypeId=-1807566855 mSubtypeLocale=ru_RU mSubtypeLanguageTag=ru-RU mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=false mSubtypeHashCode=-1807566855',
  ].join('\n')
  vi.mocked(adb).mockImplementation((args) =>
    Promise.resolve(
      args.includes('enabled_input_methods')
        ? `${GBOARD}/.LatinIME;${hash}`
        : dump,
    ),
  )
  vi.mocked(adbPassthrough).mockResolvedValue(undefined)
  const click = vi.fn().mockResolvedValue(undefined)
  const find = vi.fn().mockReturnValue({click})
  const settings = vi.spyOn(Device, 'connect').mockResolvedValue({
    find,
    close: vi.fn(),
    // Clickable row from 06-after-done.xml in the same device probe.
    dumpHierarchy: () =>
      Promise.resolve(
        `<hierarchy><node package="${GBOARD}" clickable="true" content-desc="Русский (Россия), Русский" /></hierarchy>`,
      ),
  } as unknown as Device)
  try {
    await setupLayout('ru-RU', 'Русский', out)

    expect(
      JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8')),
    ).toEqual({keyboard: 'ru-RU', layout: 'Русский', hash})
    expect(find).toHaveBeenCalledWith({textMatches: '(?i)^Languages$'})
    expect(find).not.toHaveBeenCalledWith({textMatches: '(?i)^Add keyboard$'})
  } finally {
    settings.mockRestore()
    rmSync(out, {recursive: true, force: true})
  }
})

test.each([
  {keyboard: 'es-US', layout: undefined, hash: '30'},
  {keyboard: 'es-US', layout: 'Missing', hash: '30'},
  {keyboard: 'en-US', layout: undefined, hash: '10'},
  {keyboard: 'en-US', layout: 'QWERTY', hash: '10'},
  {keyboard: 'en-US', layout: 'Dvorak', hash: '20'},
])('keeps only $keyboard $layout ($hash)', async ({keyboard, layout, hash}) => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
  const ime = `${GBOARD}/.LatinIME`
  const voice = 'voice/.Ime'
  const initial = `${ime};20;10:${voice}`
  let enabled = initial
  const addedByDone: string[] = []
  const dump = [
    'mSubtypeNameOverride=English (US) mLayoutLabelNonLocalized= mPkLayoutType=qwerty mSubtypeLanguageTag=en-US mSubtypeHashCode=10',
    'mSubtypeNameOverride=English (US) (Dvorak) mLayoutLabelNonLocalized= mPkLayoutType=dvorak mSubtypeLanguageTag=en-US mSubtypeHashCode=20',
    'mSubtypeLanguageTag=es-US mSubtypeHashCode=30',
    'mSubtypeLanguageTag=es-MX mSubtypeHashCode=40',
  ].join('\n')
  vi.mocked(adb).mockImplementation((args) => {
    if (args.includes('enabled_input_methods')) {
      if (args.includes('put')) {
        enabled = args.at(-1)!.replace(/^'|'$/g, '')
      }
      return Promise.resolve(enabled)
    }
    return Promise.resolve(
      `mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@${Number(hash).toString(16)}\n${dump}`,
    )
  })

  let screen = 'settings'
  const tried: string[] = []
  let added = '30'
  const title = (text: string) =>
    `<node resource-id="android:id/title" text="${text}" />`
  const row = keyboard === 'es-US' ? 'Español (EE.UU.)' : 'English (US)'
  const wrong = 'Español (México)'
  const device = vi.spyOn(Device, 'connect').mockResolvedValue({
    close: vi.fn(),
    dumpHierarchy: () =>
      Promise.resolve(
        screen === 'rows'
          ? `<hierarchy>${keyboard === 'es-US' ? title(wrong) : ''}${title(row)}</hierarchy>`
          : screen === 'tiles'
            ? `<hierarchy><node package="${GBOARD}" clickable="true" content-desc="${layout === 'Missing' ? 'QWERTY' : (layout ?? 'QWERTY')}" selected="true" /></hierarchy>`
            : '<hierarchy />',
      ),
    find: ({
      resourceId,
      text,
      textMatches,
    }: {
      resourceId?: string
      text?: string
      textMatches?: string
    }) => {
      const matches = (value: string) =>
        text === value ||
        (textMatches !== undefined &&
          new RegExp(textMatches.replace(/^\(\?i[u]?\)/, ''), 'iu').test(value))
      return {
        exists: () =>
          Promise.resolve(
            resourceId !== 'android:id/title' || [row, wrong].some(matches),
          ),
        wait: () => Promise.resolve(true),
        info: () => Promise.resolve({selected: true}),
        click: () => {
          if (matches('Add keyboard')) {
            screen = 'rows'
          }
          if (resourceId === 'android:id/title') {
            screen = 'tiles'
            added = matches(wrong) ? '40' : '30'
            tried.push(added)
          }
          if (matches('Done')) {
            screen = 'languages'
            if (keyboard === 'es-US') {
              addedByDone.push(added)
              enabled = `${ime};${[...new Set([...enabled.split(':')[0]!.split(';').slice(1), added])].join(';')}:${voice}`
            }
          }
          return Promise.resolve()
        },
      }
    },
  } as unknown as Device)
  try {
    if (layout === 'Missing') {
      await expect(setupLayout(keyboard, layout, out)).rejects.toThrow(
        'Unknown Gboard layout "Missing" for es-US. Available layouts: QWERTY.',
      )
      expect(addedByDone).toEqual(['40', '30'])
      expect(enabled).toBe(initial)
      return
    }
    await setupLayout(keyboard, layout, out)
    expect(
      JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8')),
    ).toEqual({keyboard, layout, hash})
    expect(enabled).toBe(`${ime};${hash}:${voice}`)
    expect(tried).toEqual(keyboard === 'es-US' ? ['40', '30'] : [])
  } finally {
    device.mockRestore()
    rmSync(out, {recursive: true, force: true})
  }
})

test.each(['30', '20'])(
  'waits for installation and checks selection readback %s',
  async (selected) => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
    const ime = `${GBOARD}/.LatinIME`
    let enabled = `${ime};20;30`
    let reads = 0
    let selectionWritten = false
    const actions: string[] = []
    const now = vi.spyOn(performance, 'now')
    vi.mocked(adb).mockImplementation((args) => {
      if (args.includes('enabled_input_methods')) {
        if (args.includes('put')) {
          enabled = args.at(-1)!.replace(/^'|'$/g, '')
          actions.push('enable')
        }
        return Promise.resolve(enabled)
      }
      if (args[1] === 'ime') {
        expect(args).toEqual(['shell', 'ime', 'set', ime])
        actions.push('ime set')
      }
      if (
        args.includes('selected_input_method_subtype') &&
        args.includes('put')
      ) {
        expect(args.at(-1)).toBe('30')
        actions.push('select')
        selectionWritten = true
      }
      if (args.includes('input_method')) {
        const installed = enabled.endsWith(';20;30') || ++reads >= 3
        actions.push(
          selectionWritten ? 'verify' : installed ? 'present' : 'pending',
        )
        if (selectionWritten && selected === '20') {
          now.mockReturnValue(Infinity)
        }
        return Promise.resolve(
          [
            `mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@${Number(selectionWritten ? selected : '20').toString(16)}`,
            'mSubtypeLanguageTag=en-US mSubtypeHashCode=20',
            installed ? 'mSubtypeLanguageTag=ru-RU mSubtypeHashCode=30' : '',
          ].join('\n'),
        )
      }
      return Promise.resolve('')
    })
    try {
      const setup = setupLayout('ru-RU', undefined, out)
      if (selected === '30') {
        await setup
        expect(actions).toEqual([
          'present',
          'enable',
          'pending',
          'pending',
          'present',
          'ime set',
          'select',
          'verify',
        ])
        expect(
          JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8')),
        ).toEqual({keyboard: 'ru-RU', hash: '30'})
      } else {
        await expect(setup).rejects.toThrow(
          'Gboard setup wanted ru-RU (30), but Android selected en-US (20).',
        )
        expect(() => readFileSync(join(out, 'gboard-layout.json'))).toThrow(
          'ENOENT',
        )
      }
    } finally {
      now.mockRestore()
      rmSync(out, {recursive: true, force: true})
    }
  },
)
