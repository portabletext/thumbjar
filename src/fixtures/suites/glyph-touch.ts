import {beforeEach, expect, test, vi} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'
import {suiteSession} from './session.ts'

// The tap and the long press on a grapheme on Android, against the fake Gboard device. The page's read and
// Chrome's hierarchy are the P0 probe's: a phone at 2.625 pixels per CSS pixel, the web view from y 275, and
// the field 21 pixels in.

/** Chrome's hierarchy: the address bar outside the web view, and the field inside it. */
const CHROME_DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node class="android.widget.EditText" package="com.android.chrome" resource-id="com.android.chrome:id/url_bar" bounds="[210,136][670,267]" />
  <node class="android.webkit.WebView" package="com.android.chrome" bounds="[0,275][1080,1520]">
    <node class="android.widget.EditText" package="com.android.chrome" resource-id="ed" bounds="[21,296][1063,1406]" />
  </node>
</hierarchy>`

/** The page's read of the `r` of `hello world`, which maps to screen point 249,329 through {@link CHROME_DUMP}. */
const R = {
  selection: {text: 'hello world', anchor: 11, focus: 11},
  grapheme: 'r',
  glyph: {x: 94.79, top: 8.76, bottom: 32.38},
  field: {left: 8, top: 8, right: 404.19, bottom: 430.67},
  viewport: {left: 0, top: 0, right: 412.19, bottom: 474.29, scale: 1},
  devicePixelRatio: 2.625,
}

beforeEach(() => {
  globalThis.gboardDevice.reset()
  globalThis.gboardDevice.keyboard = suiteSession().keyboard
  globalThis.gboardDevice.glyph = R
  globalThis.gboardDevice.caretDump = CHROME_DUMP
  vi.useFakeTimers()
})

/** Run `steps` to their end, answering the error a failed run rejects with, else the run. */
async function settled(
  context: Parameters<typeof runSteps>[0],
  steps: Parameters<typeof runSteps>[1],
) {
  const running = runSteps(context, steps).then(
    (run) => run,
    (error: unknown) => error as Error,
  )
  await vi.runAllTimersAsync()
  return await running
}

test('Scenario: A long press holds the grapheme once with input marked sent, ends on the pointercancel, and records the selection Chrome made', async (context) => {
  globalThis.gboardDevice.glyphEnd = 'cancel'
  globalThis.gboardDevice.glyphSelection = {anchor: 6, focus: 11}

  const run = await settled(context, [
    {type: 'page', name: 'load', args: 'hello world'},
    {type: 'longPress', at: 8},
  ])

  expect({
    record: 'steps' in run ? run.steps[1] : run,
    touches: globalThis.gboardDevice.glyphTouches,
  }).toEqual({
    record: {
      type: 'longPress',
      status: 'done',
      textAfter: 'hello world',
      selectionAfter: {anchor: 6, focus: 11},
      focusedAfter: true,
      keys: ['longPress'],
      events: [],
    },
    touches: ['hold at 249,329 for 1000'],
  })
})

test('Scenario: A tap past the last grapheme sends no touch, fails the call as the case’s own, and is not retried', async (context) => {
  globalThis.gboardDevice.glyph = {
    refused: "the field's text has 11 graphemes, so there is no grapheme 11",
    caseMistake: true,
  }

  const error = await settled(context, [{type: 'tap', at: 11}])

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    touches: globalThis.gboardDevice.glyphTouches,
    state: driverRuns.at(-1)?.state,
    attempts: globalThis.gboardDevice.attempt,
  }).toEqual({
    message:
      "the tap at 11 was refused: the field's text has 11 graphemes, so there is no grapheme 11",
    touches: [],
    state: 'case-mistake',
    attempts: 1,
  })
})

test('Scenario: A tap whose touch never ends in the field waits until the attempt stops it, and the call, which sent input, ends inconclusive', async (context) => {
  globalThis.gboardDevice.glyphEnd = 'none'

  const error = await settled(context, [{type: 'tap', at: 8}])

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    touches: globalThis.gboardDevice.glyphTouches,
    state: driverRuns.at(-1)?.state,
    attempts: globalThis.gboardDevice.attempt,
  }).toEqual({
    message: expect.stringMatching(/^attempt .* timed out after 180s$/),
    touches: ['tap at 249,329'],
    state: 'inconclusive',
    attempts: 1,
  })
})
