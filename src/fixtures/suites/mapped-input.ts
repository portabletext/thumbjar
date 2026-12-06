import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {beforeEach, expect, inject, test, vi} from 'vitest'
import {driverRuns, runOnDevice} from '../../driver.ts'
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
  if (!provided.panelComplete) {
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
    expect(await run).toContain('Gboard has no key for "€".')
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

  test('retries a silent mapped tap once and fails if it stays silent', async (context) => {
    gboardDevice.typedByLabel = [{Dash: ''}]
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: '-', commit: 'none'}],
    }).catch((error: Error) => error.message)
    await vi.runAllTimersAsync()
    expect(await run).toContain('Gboard key map out of date')
    expect(
      gboardDevice.calls.filter((call) => call === 'tap Dash'),
    ).toHaveLength(2)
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
