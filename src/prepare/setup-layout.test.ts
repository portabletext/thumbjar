import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, test, vi} from 'vitest'
import {adb, adbPassthrough} from '../device/adb.ts'
import {Device} from '../device/u2.ts'
import {sleep} from '../device/util.ts'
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
function android(enabled: string, dump: string, ignore?: 'enable' | 'select') {
  const state = {enabled, selected: undefined as string | undefined, puts: 0}
  vi.mocked(adb).mockImplementation((args) => {
    if (args.includes('enabled_input_methods')) {
      if (args.includes('put') && ignore !== 'enable') {
        state.enabled = args.at(-1)!.replace(/^'|'$/g, '')
        state.puts++
      }
      return Promise.resolve(state.enabled)
    }
    if (
      args.includes('selected_input_method_subtype') &&
      args.includes('put') &&
      ignore !== 'select'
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

const russian =
  'mSubtypeNameOverride=Русский (Россия) mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType= mSubtypeId=-1807566855 mSubtypeLocale=ru_RU mSubtypeLanguageTag=ru-RU mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=false mSubtypeHashCode=-1807566855'
const dvorak =
  'mSubtypeNameOverride=English (US) (Dvorak) mLayoutLabelNonLocalized= mPkLanguageTag= mPkLayoutType=dvorak mSubtypeId=77 mSubtypeLocale=en_US mSubtypeLanguageTag=en-US mSubtypeMode=keyboard mIsAuxiliary=false mOverridesImplicitlyEnabledSubtype=false mIsAsciiCapable=true mSubtypeHashCode=77'

test.each([
  {
    name: 'the disabled English companion',
    keyboard: 'ja-JP',
    layout: 'qwerty',
    enabled: '-1318396357',
    dump: inputMethod(GBOARD_IME, [japaneseQwerty, english]),
    keep: '-1318396357;1594443099',
    selected: '-1318396357',
  },
  {
    name: 'a non-Japanese default',
    keyboard: 'ru-RU',
    layout: undefined,
    enabled: '1594443099',
    dump: inputMethod(GBOARD_IME, [english, russian]),
    keep: '-1807566855',
    selected: '-1807566855',
  },
  {
    name: 'a named layout by its name suffix',
    keyboard: 'en-US',
    layout: 'Dvorak',
    enabled: '1594443099',
    dump: inputMethod(GBOARD_IME, [english, dvorak]),
    keep: '77',
    selected: '77',
  },
  {
    name: 'the enabled subtype over another registered one',
    keyboard: 'ja-JP',
    layout: 'qwerty',
    enabled: '-1318396357;1594443099',
    dump: inputMethod(GBOARD_IME, [
      english,
      japaneseQwerty,
      japaneseQwerty.replaceAll('-1318396357', '-5'),
    ]),
    keep: '-1318396357;1594443099',
    selected: '-1318396357',
  },
  {
    name: 'one record listed twice',
    keyboard: 'ja-JP',
    layout: 'qwerty',
    enabled: '1594443099',
    dump: inputMethod(GBOARD_IME, [english, japaneseQwerty, japaneseQwerty]),
    keep: '-1318396357;1594443099',
    selected: '-1318396357',
  },
])(
  'reuses $name',
  async ({keyboard, layout, enabled, dump, keep, selected}) => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
    const settings = vi
      .spyOn(Device, 'connect')
      .mockRejectedValue(new Error('opened the Add keyboard UI'))
    const addJapanese = vi.fn()
    const state = android(`${GBOARD_IME};${enabled}:${VOICE_IME}`, dump)
    try {
      await setupLayout(keyboard, layout, out, addJapanese)
      expect(state.enabled).toBe(`${GBOARD_IME};${keep}:${VOICE_IME}`)
      expect(state.selected).toBe(selected)
      expect(addJapanese).not.toHaveBeenCalled()
      expect(settings).not.toHaveBeenCalled()
      expect(
        JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8')).hash,
      ).toBe(selected)
    } finally {
      settings.mockRestore()
      rmSync(out, {recursive: true, force: true})
    }
  },
)

const otherIme = (records: string[]) =>
  inputMethod('com.example.ime/.Service', records)

test.each([
  {
    name: 'a second distinct Japanese QWERTY record',
    dump: inputMethod(GBOARD_IME, [
      english,
      japaneseQwerty,
      japaneseQwerty.replaceAll('-1318396357', '-5'),
    ]),
  },
  {
    name: 'a manifest record with a zero ID',
    dump: inputMethod(GBOARD_IME, [
      english,
      japaneseQwerty.replace('mSubtypeId=-1318396357', 'mSubtypeId=0'),
    ]),
  },
  {
    name: 'a record that is not a keyboard',
    dump: inputMethod(GBOARD_IME, [
      english,
      japaneseQwerty.replace('mSubtypeMode=keyboard', 'mSubtypeMode=voice'),
    ]),
  },
  {
    name: 'only the 12-key layout',
    dump: inputMethod(GBOARD_IME, [
      english,
      japaneseQwerty
        .replace('（QWERTY）', '（12キー）')
        .replace('extended', 'phone'),
    ]),
  },
  {
    name: 'only an extended layout type without a QWERTY name',
    dump: inputMethod(GBOARD_IME, [
      english,
      japaneseQwerty.replace('日本語（QWERTY）', '日本語'),
    ]),
  },
  {
    name: 'a record under another service in the Gboard package',
    dump: inputMethod(`${GBOARD}/.OtherService`, [english, japaneseQwerty]),
  },
  {
    name: 'a record under another input method',
    dump: [inputMethod(GBOARD_IME, [english]), otherIme([japaneseQwerty])].join(
      '\n',
    ),
  },
  {
    name: 'a record after Gboard entry ends',
    dump: `${inputMethod(GBOARD_IME, [english])}\n${japaneseQwerty}\nInput method client state`,
  },
  {
    name: 'a dump without input method headers',
    dump: [english, japaneseQwerty].join('\n'),
  },
])('adds Japanese through the UI for $name', async ({dump}) => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
  const addJapanese = vi.fn().mockRejectedValue(new Error('opened the UI'))
  const state = android(`${GBOARD_IME};1594443099:${VOICE_IME}`, dump)
  try {
    await expect(
      setupLayout('ja-JP', 'qwerty', out, addJapanese),
    ).rejects.toThrow('opened the UI')
    expect(addJapanese).toHaveBeenCalledOnce()
    expect(state.puts).toBe(0)
  } finally {
    rmSync(out, {recursive: true, force: true})
  }
})

test('an explicit layout without a name suffix or label opens the UI', async () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
  const settings = vi
    .spyOn(Device, 'connect')
    .mockRejectedValue(new Error('opened the Add keyboard UI'))
  const state = android(
    `${GBOARD_IME};1594443099`,
    inputMethod(GBOARD_IME, [english, dvorak.replace(' (Dvorak)', '')]),
  )
  try {
    await expect(setupLayout('en-US', 'Dvorak', out)).rejects.toThrow(
      'opened the Add keyboard UI',
    )
    expect(state.puts).toBe(0)
  } finally {
    settings.mockRestore()
    rmSync(out, {recursive: true, force: true})
  }
})

test.each([
  {
    ignore: 'enable' as const,
    error: 'Gboard did not keep the requested subtypes',
  },
  {
    ignore: 'select' as const,
    error: 'Gboard setup wanted ja-JP (-1318396357), but Android selected',
  },
])(
  'writes no artifact when Android $ignore is rejected',
  async ({ignore, error}) => {
    const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
    const addJapanese = vi.fn()
    const now = vi.spyOn(performance, 'now')
    android(
      `${GBOARD_IME};1594443099`,
      inputMethod(GBOARD_IME, [english, japaneseQwerty]),
      ignore,
    )
    const original = vi.mocked(adb).getMockImplementation()!
    vi.mocked(adb).mockImplementation((args, ...rest) => {
      if (args.includes('selected_input_method_subtype')) {
        now.mockReturnValue(Infinity)
      }
      return original(args, ...rest)
    })
    try {
      await expect(
        setupLayout('ja-JP', 'qwerty', out, addJapanese),
      ).rejects.toThrow(error)
      expect(addJapanese).not.toHaveBeenCalled()
      expect(() => readFileSync(join(out, 'gboard-layout.json'))).toThrow(
        'ENOENT',
      )
    } finally {
      now.mockRestore()
      rmSync(out, {recursive: true, force: true})
    }
  },
)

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
    dumpHierarchy: () => Promise.resolve(screens.languagesDesc),
  } as unknown as Device)
  try {
    await setupLayout('ru-RU', 'Русский', out)

    expect(
      JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8')),
    ).toEqual({keyboard: 'ru-RU', layout: 'Русский', hash})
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
            : screen === 'settings'
              ? screens.rootText
              : screens.languagesDesc,
      ),
    clickOnce: () => {
      screen = 'languages'
      return Promise.resolve()
    },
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

// Gboard v15.1 settings screens, reduced to the nodes that identify them (ja-setup-01 to 07 captures).
const row = (attrs: Record<string, string>, children = '') =>
  `<node package="${GBOARD}" ${Object.entries({
    'text': '',
    'content-desc': '',
    'resource-id': '',
    'clickable': 'false',
    ...attrs,
  })
    .map(([key, value]) => `${key}="${value}"`)
    .join(' ')}>${children}</node>`
const screenOf = (...nodes: string[]) =>
  `<hierarchy>${nodes.join('')}</hierarchy>`
const header = (title: string) =>
  row({'class': 'android.widget.FrameLayout', 'content-desc': title})
const languagesRow = (title: {'text'?: string; 'content-desc'?: string}) =>
  row(
    {
      class: 'android.widget.LinearLayout',
      clickable: 'true',
      bounds: '[0,527][1080,744]',
    },
    row(
      {class: 'android.widget.RelativeLayout', bounds: '[189,527][1038,744]'},
      row({
        'class': 'android.widget.TextView',
        'resource-id': 'android:id/title',
        'bounds': '[189,569][446,646]',
        ...title,
      }) +
        row({
          'class': 'android.widget.TextView',
          'resource-id': 'android:id/summary',
          'text': 'Русский (Россия) (Русский)',
        }),
    ),
  )
const installed = row({
  'class': 'android.widget.RelativeLayout',
  'clickable': 'true',
  'content-desc': 'Русский (Россия), Русский',
})
const addButton = row({
  'class': 'android.widget.Button',
  'text': 'Add keyboard',
  'resource-id': `${GBOARD}:id/add_language_button`,
  'clickable': 'true',
})
const keyboardKey = row({
  'resource-id': `${GBOARD}:id/key_pos_0_0`,
  'content-desc': 'q',
})
const searchField = (text: string, hint = 'Search language') =>
  row({
    'class': 'android.widget.EditText',
    text,
    hint,
    'resource-id': `${GBOARD}:id/0_resource_name_obfuscated`,
    'clickable': 'true',
  })
const clearQuery = row({
  'class': 'android.widget.ImageView',
  'content-desc': 'Clear query',
  'resource-id': `${GBOARD}:id/0_resource_name_obfuscated`,
  'clickable': 'true',
})
const keyboardHolder = row({'resource-id': `${GBOARD}:id/keyboard_holder`})
const screens = {
  rootText: screenOf(header('Settings'), languagesRow({text: 'Languages'})),
  rootDesc: screenOf(
    header('Settings'),
    languagesRow({'content-desc': 'Languages'}),
  ),
  languagesDesc: screenOf(header('Languages'), installed, addButton),
  languagesText: screenOf(
    row({
      'class': 'android.widget.TextView',
      'text': 'Languages',
      'resource-id': 'android:id/title',
    }),
    installed,
    addButton,
  ),
  addKeyboard: screenOf(
    header('Add keyboard'),
    row({
      'class': 'android.widget.Button',
      'content-desc': 'Search for a language',
      'clickable': 'true',
    }),
  ),
  addKeyboardSearch: screenOf(
    header('Add keyboard'),
    row({
      'class': 'android.widget.AutoCompleteTextView',
      'text': 'Russian',
      'resource-id': `${GBOARD}:id/search_src_text`,
    }),
    keyboardKey,
  ),
  // Search with its keyboard open (the keyboard_holder of ja-setup-04), and a search with no Add keyboard header.
  addKeyboardKeys: screenOf(
    header('Add keyboard'),
    row({
      'class': 'android.widget.AutoCompleteTextView',
      'text': 'Russian',
      'resource-id': `${GBOARD}:id/search_src_text`,
    }),
    row({'resource-id': `${GBOARD}:id/keyboard_holder`}),
  ),
  // Gboard 15.1 inline search (run 51077060379, ja-setup-02 to 04): an EditText under the Add keyboard header.
  // The typed query replaces the hint in its text and adds a Clear query button. Its ids are obfuscated.
  inlineSearch: screenOf(
    header('Add keyboard'),
    searchField('Search language'),
  ),
  inlineTyped: screenOf(
    header('Add keyboard'),
    searchField('Japanese'),
    clearQuery,
  ),
  inlineTypedKeys: screenOf(
    header('Add keyboard'),
    searchField('Japanese'),
    clearQuery,
    keyboardHolder,
  ),
  inlineOtherQueryKeys: screenOf(
    header('Add keyboard'),
    searchField('Russian'),
    clearQuery,
    keyboardHolder,
  ),
  inlineNoHeader: screenOf(searchField('Japanese'), clearQuery, keyboardHolder),
  inlineOtherHeader: screenOf(
    header('Theme'),
    searchField('Japanese'),
    clearQuery,
    keyboardHolder,
  ),
  inlineForeignField: screenOf(
    header('Add keyboard'),
    searchField('Japanese').replace(GBOARD, 'com.android.systemui'),
    clearQuery,
    keyboardHolder,
  ),
  inlineOtherField: screenOf(
    header('Add keyboard'),
    searchField('Japanese', 'Name'),
    clearQuery,
    keyboardHolder,
  ),
  clearOnly: screenOf(header('Add keyboard'), clearQuery, keyboardHolder),
  unrelatedSearch: screenOf(
    header('Theme'),
    row({
      'class': 'android.widget.AutoCompleteTextView',
      'resource-id': `${GBOARD}:id/search_src_text`,
    }),
    row({'resource-id': `${GBOARD}:id/keyboard_holder`}),
  ),
  searchOnly: screenOf(
    row({
      'class': 'android.widget.AutoCompleteTextView',
      'resource-id': `${GBOARD}:id/search_src_text`,
    }),
  ),
  layouts: screenOf(
    header('Русский'),
    row({
      'class': 'android.widget.Button',
      'text': 'Done',
      'resource-id': `${GBOARD}:id/language_specific_setting_done_button`,
      'clickable': 'true',
    }),
  ),
  titleOnly: screenOf(header('Languages')),
  // A Settings row whose title has no area.
  rootZeroArea: screenOf(
    header('Settings'),
    languagesRow({text: 'Languages'}),
  ).replace('[189,569][446,646]', '[189,569][189,646]'),
  theme: screenOf(
    header('Theme'),
    row({
      'class': 'android.widget.TextView',
      'text': 'Languages',
      'resource-id': 'android:id/title',
    }),
  ),
}

const texts = (xml: string) =>
  [...xml.matchAll(/ text="([^"]+)"/g)].map((match) => match[1]).join('\n')

// Gboard's settings with the Russian default already added. `lag` is how many dumps still show the old screen.
function resumeAt(
  start: keyof typeof screens,
  options: {
    back?: Partial<Record<keyof typeof screens, keyof typeof screens>>
    lag?: number
    blank?: number
    // Dumps a Back takes to show its screen, and the unrelated status bar clock a dump carries.
    backLag?: number
    churn?: boolean
    // Seconds each dump takes, on a clock that the mocked sleep also advances.
    dumpSeconds?: number
  } = {},
) {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-layout-'))
  const hash = '-1807566855'
  const dump = `mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@9442b7f9\n${russian}`
  vi.mocked(adb).mockImplementation((args) =>
    Promise.resolve(
      args.includes('enabled_input_methods')
        ? `${GBOARD}/.LatinIME;${hash}`
        : dump,
    ),
  )
  let screen = start
  let blank = options.blank ?? 0
  let lag = 0
  let pending: keyof typeof screens | undefined
  let clock = 0
  let dumps = 0
  const now = options.dumpSeconds
    ? vi.spyOn(performance, 'now').mockImplementation(() => clock)
    : undefined
  if (options.dumpSeconds) {
    vi.mocked(sleep).mockImplementation((seconds) => {
      clock += seconds * 1_000
      return Promise.resolve()
    })
  }
  const taps: string[] = []
  const backs: string[] = []
  vi.mocked(adbPassthrough).mockImplementation((args) => {
    if (args.includes('KEYCODE_BACK')) {
      backs.push(screen)
      pending = options.back?.[screen]
      lag = options.backLag ?? 0
    }
    return Promise.resolve(undefined as never)
  })
  const dumpHierarchy = () => {
    if (blank > 0) {
      blank--
      return Promise.resolve('<hierarchy rotation="0" />')
    }
    if (pending && lag-- <= 0) {
      screen = pending
      pending = undefined
    }
    clock += (options.dumpSeconds ?? 0) * 1_000
    dumps++
    return Promise.resolve(
      options.churn
        ? screens[screen].replace(
            '</hierarchy>',
            `<node package="com.android.systemui" resource-id="com.android.systemui:id/clock" text="11:${dumps}" /></hierarchy>`,
          )
        : screens[screen],
    )
  }
  const open = () => {
    taps.push(screen)
    pending = 'languagesDesc'
    lag = options.lag ?? 0
  }
  const device = vi.spyOn(Device, 'connect').mockResolvedValue({
    close: vi.fn(),
    dumpHierarchy,
    clickOnce: (x: number, y: number) => {
      if (screen === 'rootText' || screen === 'rootDesc') {
        expect(x).toBeGreaterThanOrEqual(189)
        expect(x).toBeLessThanOrEqual(446)
        expect(y).toBeGreaterThanOrEqual(569)
        expect(y).toBeLessThanOrEqual(646)
      }
      open()
      return Promise.resolve()
    },
    // A text lookup as the real selector reads it. Only the Languages row opens a screen.
    find: ({textMatches}: {textMatches?: string}) => ({
      click: async () => {
        // The real selector polls the live screen before it gives up.
        for (let poll = 0; poll < 6; poll++) {
          await dumpHierarchy()
        }
        const text = textMatches?.replace('(?i)', '')
        if (!text || !new RegExp(text, 'im').test(texts(screens[screen]))) {
          throw new Error(`no node matching ${JSON.stringify(textMatches)}`)
        }
        if (text === '^Add keyboard$') {
          throw new Error('tapped Add keyboard for an installed layout')
        }
        if (text === '^Languages$') {
          open()
        }
      },
    }),
  } as unknown as Device)
  const done = () => {
    device.mockRestore()
    now?.mockRestore()
    vi.mocked(sleep).mockReset()
    rmSync(out, {recursive: true, force: true})
  }
  const run = () => setupLayout('ru-RU', 'Русский', out)
  const result = () =>
    JSON.parse(readFileSync(join(out, 'gboard-layout.json'), 'utf8'))
  return {out, run, result, taps, backs, done, hash, elapsed: () => clock}
}

test.each(['languagesDesc', 'languagesText'] as const)(
  'addLayout continues when Gboard settings resume on Languages (%s)',
  async (start) => {
    const gboard = resumeAt(start)
    try {
      await gboard.run()
      expect(gboard.result().hash).toBe(gboard.hash)
      expect(gboard.taps).toEqual([])
      expect(gboard.backs).toEqual([])
    } finally {
      gboard.done()
    }
  },
)

test.each([
  {start: 'rootText' as const, lag: 0},
  {start: 'rootText' as const, lag: 2},
  {start: 'rootDesc' as const, lag: 0},
  {start: 'rootDesc' as const, lag: 2},
])(
  'addLayout taps the Settings row once, named by $start, destination $lag dumps late',
  async ({start, lag}) => {
    const gboard = resumeAt(start, {lag})
    try {
      await gboard.run()
      expect(gboard.result().hash).toBe(gboard.hash)
      expect(gboard.taps).toEqual([start])
    } finally {
      gboard.done()
    }
  },
)

test('addLayout waits for a destination that renders late', async () => {
  const gboard = resumeAt('languagesDesc', {blank: 4})
  try {
    await gboard.run()
    expect(gboard.result().hash).toBe(gboard.hash)
    expect(gboard.taps).toEqual([])
  } finally {
    gboard.done()
  }
})

test.each([
  {start: 'addKeyboard' as const, backs: ['addKeyboard']},
  {
    start: 'addKeyboardSearch' as const,
    backs: ['addKeyboardSearch', 'addKeyboard'],
  },
  {start: 'layouts' as const, backs: ['layouts', 'addKeyboard']},
])('addLayout backs out of $start with Back only', async ({start, backs}) => {
  const gboard = resumeAt(start, {
    back: {
      layouts: 'addKeyboard',
      addKeyboardSearch: 'addKeyboard',
      addKeyboard: 'languagesDesc',
    },
  })
  try {
    await gboard.run()
    expect(gboard.result().hash).toBe(gboard.hash)
    expect(gboard.backs).toEqual(backs)
    expect(gboard.taps).toEqual([])
  } finally {
    gboard.done()
  }
})

test.each(['titleOnly', 'theme'] as const)(
  'addLayout fails with the hierarchy on the unrecognised screen %s',
  async (start) => {
    const gboard = resumeAt(start)
    try {
      await expect(gboard.run()).rejects.toThrow(/did not reach Languages/)
      expect(gboard.taps).toEqual([])
      expect(gboard.backs).toEqual([])
      expect(
        readFileSync(join(gboard.out, 'gboard-missing-languages.xml'), 'utf8'),
      ).toBe(screens[start])
    } finally {
      gboard.done()
    }
  },
)

test.each(['unrelatedSearch', 'searchOnly', 'rootZeroArea'] as const)(
  'addLayout sends neither tap nor Back on %s',
  async (start) => {
    const gboard = resumeAt(start)
    try {
      await expect(gboard.run()).rejects.toThrow(/did not reach Languages/)
      expect(gboard.taps).toEqual([])
      expect(gboard.backs).toEqual([])
      expect(
        readFileSync(join(gboard.out, 'gboard-missing-languages.xml'), 'utf8'),
      ).toBe(screens[start])
    } finally {
      gboard.done()
    }
  },
)

test.each(['addKeyboard', 'addKeyboardKeys'] as const)(
  'addLayout sends one Back from %s while only the status bar clock changes',
  async (start) => {
    const gboard = resumeAt(start, {churn: true})
    try {
      await expect(gboard.run()).rejects.toThrow(/did not reach Languages/)
      expect(gboard.backs).toEqual([start])
    } finally {
      gboard.done()
    }
  },
)

test('addLayout waits for a delayed Back that shows only clock changes meanwhile', async () => {
  const gboard = resumeAt('addKeyboard', {
    back: {addKeyboard: 'languagesDesc'},
    backLag: 3,
    churn: true,
  })
  try {
    await gboard.run()
    expect(gboard.result().hash).toBe(gboard.hash)
    expect(gboard.backs).toEqual(['addKeyboard'])
  } finally {
    gboard.done()
  }
})

test('addLayout sends a second Back only after the search keyboard is dismissed', async () => {
  const gboard = resumeAt('addKeyboardKeys', {
    back: {
      addKeyboardKeys: 'addKeyboardSearch',
      addKeyboardSearch: 'addKeyboard',
      addKeyboard: 'languagesDesc',
    },
    backLag: 2,
    churn: true,
  })
  try {
    await gboard.run()
    expect(gboard.result().hash).toBe(gboard.hash)
    expect(gboard.backs).toEqual([
      'addKeyboardKeys',
      'addKeyboardSearch',
      'addKeyboard',
    ])
  } finally {
    gboard.done()
  }
})

test('addLayout stops polling for Languages after 15 seconds', async () => {
  const gboard = resumeAt('rootText', {lag: Infinity, dumpSeconds: 1})
  try {
    await expect(gboard.run()).rejects.toThrow(/did not reach Languages/)
    expect(gboard.taps).toEqual(['rootText'])
    expect(gboard.elapsed()).toBeLessThanOrEqual(16_000)
  } finally {
    gboard.done()
  }
})

test('addLayout sends nothing when the dump leaves no time to see the result', async () => {
  const gboard = resumeAt('rootText', {dumpSeconds: 14.8})
  try {
    await expect(gboard.run()).rejects.toThrow(/did not reach Languages/)
    expect(gboard.taps).toEqual([])
    expect(gboard.backs).toEqual([])
  } finally {
    gboard.done()
  }
})

// Back transitions below are simulated from the recorded screens, not observed on a device.
test.each([
  {start: 'inlineSearch' as const, backs: ['inlineSearch']},
  {start: 'inlineTyped' as const, backs: ['inlineTyped']},
  {
    start: 'inlineTypedKeys' as const,
    backs: ['inlineTypedKeys', 'inlineTyped'],
  },
  {
    start: 'inlineOtherQueryKeys' as const,
    backs: ['inlineOtherQueryKeys', 'inlineTyped'],
  },
])(
  'addLayout backs out of the inline search $start with Back only',
  async ({start, backs}) => {
    const gboard = resumeAt(start, {
      back: {
        inlineTypedKeys: 'inlineTyped',
        inlineOtherQueryKeys: 'inlineTyped',
        inlineTyped: 'languagesDesc',
        inlineSearch: 'languagesDesc',
      },
      churn: true,
      backLag: 1,
    })
    try {
      await gboard.run()
      expect(gboard.result().hash).toBe(gboard.hash)
      expect(gboard.backs).toEqual(backs)
      expect(gboard.taps).toEqual([])
    } finally {
      gboard.done()
    }
  },
)

test.each([
  'inlineNoHeader',
  'inlineOtherHeader',
  'inlineForeignField',
  'inlineOtherField',
  'clearOnly',
] as const)(
  'addLayout sends neither tap nor Back on the inline search lookalike %s',
  async (start) => {
    const gboard = resumeAt(start)
    try {
      await expect(gboard.run()).rejects.toThrow(/did not reach Languages/)
      expect(gboard.taps).toEqual([])
      expect(gboard.backs).toEqual([])
    } finally {
      gboard.done()
    }
  },
)

test('addLayout sends one Back from an inline search that does not change', async () => {
  const gboard = resumeAt('inlineTypedKeys', {churn: true})
  try {
    await expect(gboard.run()).rejects.toThrow(
      /Back from the search-keyboard screen did not reach Languages/,
    )
    expect(gboard.backs).toEqual(['inlineTypedKeys'])
  } finally {
    gboard.done()
  }
})

// reachLanguages on its own, with the dumps and the clock each case scripts. Imported here so this file
// still loads against code without the helper.
async function reach(
  dumps: (index: number, at: number) => string,
  options: {
    snapSeconds?: number
    tapSeconds?: number
    backSeconds?: number
  } = {},
) {
  const {reachLanguages} = await import('./gboard-languages.ts')
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-reach-'))
  let clock = 0
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
  const taps: [number, number][] = []
  const backs: number[] = []
  const snaps: string[] = []
  const sleeps: number[] = []
  let dumped = 0
  vi.mocked(sleep).mockImplementation((seconds) => {
    sleeps.push(seconds)
    clock += seconds * 1_000
    return Promise.resolve()
  })
  vi.mocked(adbPassthrough).mockImplementation((args) => {
    if (args.includes('KEYCODE_BACK')) {
      backs.push(dumped)
      clock += (options.backSeconds ?? 0) * 1_000
    }
    return Promise.resolve(undefined as never)
  })
  const device = {
    dumpHierarchy: () => Promise.resolve(dumps(dumped++, clock)),
    clickOnce: (x: number, y: number) => {
      taps.push([x, y])
      clock += (options.tapSeconds ?? 0) * 1_000
      return Promise.resolve()
    },
  } as unknown as Device
  const snap = (name: string) => {
    snaps.push(name)
    clock += (options.snapSeconds ?? 0) * 1_000
    return Promise.resolve()
  }
  const run = () => reachLanguages(device, out, snap)
  const saved = () =>
    readFileSync(join(out, 'gboard-missing-languages.xml'), 'utf8')
  const done = () => {
    now.mockRestore()
    vi.mocked(sleep).mockReset()
    rmSync(out, {recursive: true, force: true})
  }
  return {run, saved, taps, backs, snaps, sleeps, dumped: () => dumped, done}
}
const stamped = (xml: string, index: number) =>
  xml.replace('</hierarchy>', `<!-- dump ${index} --></hierarchy>`)
const movedRow = screens.rootText.replaceAll(
  '[189,569][446,646]',
  '[189,869][446,946]',
)

test('reachLanguages taps nothing when a slow settings snapshot uses the budget', async () => {
  const gboard = await reach((index) => stamped(screens.rootText, index), {
    snapSeconds: 14.8,
  })
  try {
    const error = await gboard.run().catch((caught: Error) => caught)
    expect(gboard.taps).toEqual([])
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(
      /stopped before tapping the Languages row/,
    )
    expect((error as Error).message).not.toMatch(/did not open/)
    expect(gboard.snaps).toEqual(['settings', 'missing-languages'])
    // The dump after the snapshot is the one saved, not the one taken before it.
    expect(gboard.saved()).toContain('<!-- dump 1 -->')
    expect(gboard.dumped()).toBe(2)
  } finally {
    gboard.done()
  }
})

test('reachLanguages taps the row of a fresh dump after a timely settings snapshot', async () => {
  const dumps = [screens.rootText, movedRow, screens.languagesDesc]
  const gboard = await reach((index) => dumps[index]!, {snapSeconds: 0.2})
  try {
    await gboard.run()
    expect(gboard.taps).toEqual([[317, 907]])
    expect(gboard.snaps).toEqual(['settings', 'languages'])
  } finally {
    gboard.done()
  }
})

test.each([
  {name: 'shows Languages', after: screens.languagesDesc, ok: true},
  {name: 'still shows Settings', after: screens.rootText, ok: false},
])(
  'reachLanguages takes one last dump after a tap that crosses the deadline and $name',
  async ({after, ok}) => {
    const gboard = await reach(
      (index) => stamped(index < 2 ? screens.rootText : after, index),
      {tapSeconds: 15},
    )
    try {
      if (ok) {
        await gboard.run()
      } else {
        await expect(gboard.run()).rejects.toThrow(
          /the Languages row did not open Languages/,
        )
        expect(gboard.saved()).toContain('<!-- dump 2 -->')
      }
      expect(gboard.taps).toHaveLength(1)
      expect(gboard.dumped()).toBe(3)
    } finally {
      gboard.done()
    }
  },
)

test('reachLanguages observes a tap even when the following wait crosses the deadline', async () => {
  const gboard = await reach(
    (index) => (index < 2 ? screens.rootText : screens.languagesDesc),
    {tapSeconds: 14.8},
  )
  try {
    await gboard.run()
    expect(gboard.taps).toHaveLength(1)
    expect(gboard.dumped()).toBe(3)
  } finally {
    gboard.done()
  }
})

// The destination renders at 14.9 s. An immediate read after a 14.8 s action still returns the start screen.
test.each([
  {via: 'tap', start: screens.rootText, seconds: 14.8, waits: [0.2]},
  {via: 'tap', start: screens.rootText, seconds: 15, waits: []},
  {via: 'tap', start: screens.rootText, seconds: 15.2, waits: []},
  {via: 'Back', start: screens.addKeyboard, seconds: 14.8, waits: [0.2]},
  {via: 'Back', start: screens.addKeyboard, seconds: 15, waits: []},
  {via: 'Back', start: screens.addKeyboard, seconds: 15.2, waits: []},
])(
  'reachLanguages checks for a delayed screen after $via returns at $seconds s',
  async ({via, start, seconds, waits}) => {
    const key = via === 'tap' ? 'tapSeconds' : 'backSeconds'
    const check = (gboard: Awaited<ReturnType<typeof reach>>) => {
      expect(gboard.taps).toHaveLength(via === 'tap' ? 1 : 0)
      expect(gboard.backs).toHaveLength(via === 'Back' ? 1 : 0)
      expect(gboard.sleeps).toEqual(waits)
      expect(gboard.dumped()).toBe(via === 'tap' ? 3 : 2)
    }
    const rendered = await reach(
      (_, at) => (at >= 14_900 ? screens.languagesDesc : start),
      {[key]: seconds},
    )
    try {
      await rendered.run()
      check(rendered)
    } finally {
      rendered.done()
    }
    const same = await reach((_, at) => stamped(start, at), {
      [key]: seconds,
    })
    try {
      await expect(same.run()).rejects.toThrow(
        via === 'tap'
          ? /the Languages row did not open Languages/
          : /Back from the add-keyboard screen did not reach Languages/,
      )
      check(same)
      expect(same.saved()).toContain(
        `<!-- dump ${Math.max(seconds * 1_000, 15_000)} -->`,
      )
    } finally {
      same.done()
    }
  },
)

test('reachLanguages sends no tap from the last of its 30 dumps', async () => {
  const gboard = await reach((index) =>
    index < 29 ? screens.titleOnly : screens.rootText,
  )
  try {
    vi.mocked(sleep).mockReset()
    await expect(gboard.run()).rejects.toThrow(
      /stopped before tapping the Languages row/,
    )
    expect(gboard.taps).toEqual([])
    expect(gboard.dumped()).toBe(30)
  } finally {
    gboard.done()
  }
})

test('reachLanguages observes the Back sent from its second to last dump', async () => {
  const gboard = await reach((index) =>
    index < 28
      ? screens.titleOnly
      : index === 28
        ? screens.addKeyboard
        : screens.languagesDesc,
  )
  try {
    vi.mocked(sleep).mockReset()
    await gboard.run()
    expect(gboard.backs).toEqual([29])
    expect(gboard.dumped()).toBe(30)
  } finally {
    gboard.done()
  }
})

test('addLayout reports that no Back was sent when the dump leaves no time', async () => {
  const gboard = resumeAt('addKeyboard', {dumpSeconds: 14.8})
  try {
    await expect(gboard.run()).rejects.toThrow(
      /stopped before sending Back from the add-keyboard screen/,
    )
    expect(gboard.backs).toEqual([])
  } finally {
    gboard.done()
  }
})
