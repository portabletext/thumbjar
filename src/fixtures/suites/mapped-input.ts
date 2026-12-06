import {existsSync} from 'node:fs'
import {beforeEach, expect, inject, test, vi} from 'vitest'
import {driverRuns, runOnDevice} from '../../driver.ts'
import {writeKeyMap} from '../../key-map.ts'

beforeEach(() => {
  gboardDevice.reset()
  gboardDevice.keyboard = inject('thumbjar')?.keyboard ?? 'en'
  gboardDevice.recordEvents = true
  vi.useFakeTimers()
})

if (inject('thumbjar')?.keyboard === 'ja') {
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
    ).toEqual(['swipe up', 'swipe down', 'tap 一般', 'swipe up', 'swipe down'])
  })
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

  test('rejects an unavailable character before sending input', async (context) => {
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: 'a€', commit: 'none'}],
    }).catch((error: Error) => error.message)
    await vi.runAllTimersAsync()
    expect(await run).toContain(
      'Gboard has no key for "€". Pages searched include letters, capitals, symbols.',
    )
    expect(
      gboardDevice.calls
        .filter((call) => call.startsWith('tap '))
        .every((call) => call === 'tap field'),
    ).toBe(true)
  })

  test('a mismatched key fails once and removes its cached map', async (context) => {
    const map = inject('thumbjarKeys')!
    writeKeyMap(map.cacheFile!, map)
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

  test('checks what Gboard sent before an editor rewrites it', async (context) => {
    gboardDevice.rewrittenText = '_'
    const run = runOnDevice(context, {
      steps: [{type: 'compose', text: '-', commit: 'none'}],
    })
    await vi.runAllTimersAsync()
    expect((await run).text).toBe('_')
  })
}
