import {existsSync, unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {beforeEach, expect, inject, test, vi} from 'vitest'
import {Device} from '../../device/u2.ts'
import {driverRuns, runOnDevice} from '../../driver.ts'
import {androidKeyboardWalk} from '../../gboard/key-map.ts'
import {readKeyMap, writeKeyMap} from '../../key-map.ts'

beforeEach(() => {
  gboardDevice.reset()
  gboardDevice.keyboard = inject('thumbjar')?.keyboard ?? 'en'
  gboardDevice.recordEvents = true
  const map = inject('thumbjarKeys')
  if (map?.cacheFile && map.keyboard === gboardDevice.keyboard) {
    writeKeyMap(map.cacheFile, map)
  }
  vi.useFakeTimers()
})

const provided = inject('thumbjarKeys')

if (!provided || provided.keyboard !== inject('thumbjar')?.keyboard) {
  test('discovers a literal symbol with no matching map', async (context) => {
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: '#', commit: 'none'}],
    })
    void run.catch(() => {})
    await vi.runAllTimersAsync()
    expect((await run).text).toBe('#')
    expect(
      gboardDevice.calls.filter((call) => call === 'probe field'),
    ).toHaveLength(1)
    const artifact = readKeyMap(
      join(process.env.THUMBJAR_OUT_DIR!, 'thumbjar-keys.json'),
    )
    expect([artifact?.keyboard, artifact?.layout]).toEqual(['en', 'qwerty'])
  })
} else if (inject('thumbjar')?.keyboard === 'ja') {
  test('discovery reset uses Gboard switches instead of Android Back', async () => {
    gboardDevice.layout = 'richSymbols'
    const device = await Device.connect()
    const reset = androidKeyboardWalk(device).reset()
    await vi.runAllTimersAsync()
    await reset
    expect(gboardDevice.calls).not.toContain(
      'shell input keyevent KEYCODE_BACK',
    )
    expect(gboardDevice.layout).toBe('letters')
  })

  test('starts from romaji when an earlier aborted attempt left the panel open', async (context) => {
    gboardDevice.layout = 'richSymbols'
    const run = runOnDevice(context, {
      steps: [{type: 'compose', letters: 'k', commit: 'none'}],
    })
    void run.catch(() => {})
    await vi.runAllTimersAsync()
    expect((await run).text).toBe('k')
  })

  if (!provided.panelComplete) {
    test('saves partial discovery and names the missing symbol on timeout', async (context) => {
      gboardDevice.hungProbeLabel = '節記号'
      const run = runOnDevice(context, {
        steps: [{type: 'compose', text: '@§', commit: 'none'}],
      }).catch((error: Error) => error.message)
      await vi.runAllTimersAsync()
      expect(await run).toMatch(/search for "§".*一般/i)
      expect(gboardDevice.attempt).toBe(1)
      const saved = readKeyMap(provided.cacheFile!)
      expect(saved?.panelComplete).not.toBe(true)
      expect(
        saved?.pages
          .find(({name}) => name === '一般')
          ?.keys.some((key) => key.effect === 'types' && key.typed === '@'),
      ).toBe(true)
    })

    test('discovers a clipped symbol on demand and reuses it', async (context) => {
      gboardDevice.pageText = 'prefix'
      const run = runOnDevice(context, {
        steps: [
          {type: 'compose', text: '§', commit: 'none'},
          {type: 'compose', text: '§', commit: 'none'},
        ],
      })
      void run.catch(() => {})
      await vi.runAllTimersAsync()
      const result = await run
      expect(result.text).toBe('prefix§§')
      expect(result.steps[0]?.keys).toContain('記号キーボード')
      expect(
        gboardDevice.calls.filter((call) => call === 'probe field'),
      ).toHaveLength(1)
      const cached = readKeyMap(provided.cacheFile!)
      expect(
        cached?.pages.some(({keys}) =>
          keys.some((key) => key.effect === 'types' && key.typed === '§'),
        ),
      ).toBe(true)
    })
  } else {
    test('checks the new suffix of a growing composition', async (context) => {
      gboardDevice.composeMappedSymbols = true
      const run = runOnDevice(context, {
        steps: [{type: 'compose', text: '§§', commit: 'none'}],
      })
      void run.catch(() => {})
      await vi.runAllTimersAsync()
      const result = await run
      expect(result.text).toBe('§§')
      expect(
        result.events
          .filter(({type}) => type === 'beforeinput')
          .map(({inputType, data}) => [inputType, data]),
      ).toEqual([
        ['insertCompositionText', '§'],
        ['insertCompositionText', '§§'],
      ])
    })

    test('reopens romaji before retrying an attempt that timed out entering the panel', async (context) => {
      gboardDevice.hungTaps = [4]
      const run = runOnDevice(context, {
        steps: [{type: 'compose', text: '§', commit: 'none'}],
      })
      void run.catch(() => {})
      await vi.runAllTimersAsync()
      expect((await run).text).toBe('§')
      expect(gboardDevice.attempt).toBe(2)
    })

    test('a failed symbol tap returns Gboard to romaji', async (context) => {
      gboardDevice.typedByLabel = [{節記号: '_'}]
      const run = runOnDevice(context, {
        steps: [{type: 'compose', text: '§', commit: 'none'}],
      }).catch((error: Error) => error.message)
      await vi.runAllTimersAsync()
      expect(await run).toContain('Gboard key map out of date')
      expect(gboardDevice.layout).toBe('letters')
    })
    test('scrolls a clipped symbol row and reopens the general grid from history', async (context) => {
      const run = runOnDevice(context, {
        steps: [
          {type: 'compose', text: '°(§', commit: 'none'},
          {type: 'compose', letters: 'k', commit: 'none'},
        ],
      })
      await vi.runAllTimersAsync()
      expect((await run).text).toBe('°(§k')
      expect(
        gboardDevice.calls.filter(
          (call) => call.startsWith('swipe') || call === 'tap 一般',
        ),
      ).toEqual(['swipe up', 'tap 一般', 'swipe up'])
    })
  }
} else {
  test('reports a missing provided cache before attempting to type', async (context) => {
    unlinkSync(provided.cacheFile!)
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: '-', commit: 'none'}],
    }).catch((error: Error) => error.message)
    await vi.runAllTimersAsync()
    expect(await run).toMatch(/key map out of date.*run thumbjar again/i)
    expect(gboardDevice.calls).not.toContain('probe field')
  })

  test('routes literal input and returns to letters for the next step', async (context) => {
    gboardDevice.returningKeys = ['Dash']
    gboardDevice.laggingLayoutDump = true
    const run = runOnDevice(context, {
      steps: [
        {type: 'compose', text: '--', commit: 'none'},
        {type: 'compose', letters: 'a', commit: 'none'},
      ],
    })
    await vi.runAllTimersAsync()
    expect((await run).text).toBe('--a')
    expect(
      gboardDevice.calls.filter((call) => call === 'tap Symbol keyboard'),
    ).toHaveLength(2)
  })

  for (const text of ['hello', 'Hello. world ABC']) {
    test(`types ${text} with device-style input events and lagging Shift dumps`, async (context) => {
      gboardDevice.autoCapitalize = true
      gboardDevice.laggingShiftDump = true
      gboardDevice.laggingLayoutDump = true
      const run = runOnDevice(context, {
        steps: [{type: 'compose', text, commit: 'none'}],
      })
      await vi.runAllTimersAsync()
      expect((await run).text).toBe(text)
      expect(
        gboardDevice.events
          .filter(({type}) => type === 'beforeinput')
          .map(({inputType, data, isComposing}) => [
            inputType,
            data,
            isComposing,
          ]),
      ).toEqual([...text].map((character) => ['insertText', character, false]))
    })
  }

  test('rejects an unavailable character before sending input', async (context) => {
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: 'a€', commit: 'none'}],
    }).catch((error: Error) => error.message)
    await vi.runAllTimersAsync()
    expect(await run).toContain(
      'Gboard has no key for "€" on any page thumbjar can see.',
    )
    expect(
      gboardDevice.calls
        .filter((call) => call.startsWith('tap '))
        .every((call) => call === 'tap field'),
    ).toBe(true)
  })

  test('a mismatched key fails once and removes its cached map', async (context) => {
    const map = inject('thumbjarKeys')!
    gboardDevice.typedByLabel = [{Dash: '_'}]
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: '-', commit: 'none'}],
    }).catch((error: Error) => error.message)
    await vi.runAllTimersAsync()
    expect(await run).toContain('Gboard key map out of date')
    expect(existsSync(map.cacheFile!)).toBe(false)
    expect(gboardDevice.attempt).toBe(1)
    expect(driverRuns.at(-1)?.state).toBe('inconclusive')
  })

  test('a mapped tap that produces no input fails once and leaves the cached map alone', async (context) => {
    const cacheFile = inject('thumbjarKeys')!.cacheFile!
    gboardDevice.typedByLabel = [{Dash: ''}]
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: '-', commit: 'none'}],
    }).catch((error: Error) => error.message)
    await vi.runAllTimersAsync()
    expect(await run).toContain('Gboard typed nothing for the "Dash" tap.')
    expect(
      gboardDevice.calls.filter((call) => call === 'tap Dash'),
    ).toHaveLength(1)
    expect(existsSync(cacheFile)).toBe(true)
    expect(gboardDevice.layout).toBe('letters')
  })

  test('checks what Gboard sent before an editor rewrites it', async (context) => {
    gboardDevice.rewrittenText = '_'
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: '-', commit: 'none'}],
    })
    await vi.runAllTimersAsync()
    expect((await run).text).toBe('_')
  })
}
