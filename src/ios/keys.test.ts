import {expect, test, vi} from 'vitest'
import type {Browser} from 'webdriverio'
import {nativeKeyboard} from './keys.ts'

test('doubleTapAt sends two touch taps as pointer actions, not mobile: doubleTap', async () => {
  const execute = vi.fn()
  const performActions = vi.fn()
  const releaseActions = vi.fn()
  const native = vi.fn(() => Promise.resolve())
  const browser = {
    execute,
    performActions,
    releaseActions,
  } as unknown as Browser

  await nativeKeyboard(browser, native).doubleTapAt(61.4, 82.6)

  expect(execute).not.toHaveBeenCalled()
  expect(native).toHaveBeenCalledOnce()
  expect(performActions).toHaveBeenCalledExactlyOnceWith([
    {
      type: 'pointer',
      id: 'finger',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', duration: 0, x: 61, y: 83},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 90},
        {type: 'pointerUp', button: 0},
        {type: 'pause', duration: 120},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 90},
        {type: 'pointerUp', button: 0},
      ],
    },
  ])
  expect(releaseActions).toHaveBeenCalledOnce()
  expect(releaseActions.mock.invocationCallOrder[0]).toBeGreaterThan(
    performActions.mock.invocationCallOrder[0]!,
  )
})
