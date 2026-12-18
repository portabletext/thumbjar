import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {beforeEach, expect, test, vi} from 'vitest'
import {callDirectory, driverRuns} from '../../driver.ts'
import {runSteps} from '../../run-steps.test-support.ts'
import {suiteSession} from './session.ts'

// The caret tap on Android, against the fake Gboard device. The page's caret and Chrome's hierarchy are the
// P0 probe's: a phone at 2.625 pixels per CSS pixel, the web view from y 275, and the field 21 pixels in.

/** Chrome's hierarchy: the address bar outside the web view, and the field inside it. */
const CHROME_DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node class="android.widget.EditText" package="com.android.chrome" resource-id="com.android.chrome:id/url_bar" bounds="[210,136][670,267]" />
  <node class="android.webkit.WebView" package="com.android.chrome" bounds="[0,275][1080,1520]">
    <node class="android.widget.EditText" package="com.android.chrome" resource-id="ed" bounds="[21,296][1063,1406]" />
  </node>
</hierarchy>`

/** The page's read of a caret after `x`, which maps to screen point 61,329 through {@link CHROME_DUMP}. */
const CARET = {
  selection: {text: 'x', anchor: 1, focus: 1},
  caret: {x: 23.24, top: 8.76, bottom: 32.38},
  field: {left: 8, top: 8, right: 404.19, bottom: 430.67},
  viewport: {left: 0, top: 0, right: 412.19, bottom: 474.29, scale: 1},
  devicePixelRatio: 2.625,
  touchEnds: 0,
}

beforeEach(() => {
  globalThis.gboardDevice.reset()
  globalThis.gboardDevice.keyboard = suiteSession().keyboard
  globalThis.gboardDevice.caret = CARET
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

test('Scenario: A caret tap taps the caret once with input marked sent, and records it after the page saw the touch end', async (context) => {
  const run = await settled(context, [
    {type: 'page', name: 'load', args: 'x'},
    {type: 'tapCaret'},
  ])

  expect({
    record: 'steps' in run ? run.steps[1] : run,
    caretTaps: globalThis.gboardDevice.caretTaps,
  }).toEqual({
    record: {
      type: 'tapCaret',
      status: 'done',
      textAfter: 'x',
      selectionAfter: {anchor: 1, focus: 1},
      focusedAfter: true,
      keys: ['caret'],
      events: [],
    },
    caretTaps: ['61,329'],
  })
})

test('Scenario: A caret tap refused for a mistake in the case sends no touch, fails the call as the case’s own, and is not retried', async (context) => {
  globalThis.gboardDevice.caret = {
    refused:
      'the caret is not visible: it is at 37,401.5 and the visual viewport is 0,0 to 402,377, in CSS pixels',
    caseMistake: true,
  }

  const error = await settled(context, [{type: 'tapCaret'}])

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    caretTaps: globalThis.gboardDevice.caretTaps,
    state: driverRuns.at(-1)?.state,
    attempts: globalThis.gboardDevice.attempt,
  }).toEqual({
    message:
      'the caret tap was refused: the caret is not visible: it is at 37,401.5 and the visual viewport is 0,0 to 402,377, in CSS pixels',
    caretTaps: [],
    state: 'case-mistake',
    attempts: 1,
  })
})

test('Scenario: A caret tap after typing, refused for a mistake in the case, still fails the call as the case’s own', async (context) => {
  globalThis.gboardDevice.caret = {
    refused:
      'text is selected (0 to 1 in UTF-16 offsets), so there is no caret to tap',
    caseMistake: true,
  }

  const error = await settled(context, [
    {type: 'compose', letters: 'a', commit: 'space'},
    {type: 'tapCaret'},
  ])

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    state: driverRuns.at(-1)?.state,
    attempts: globalThis.gboardDevice.attempt,
  }).toEqual({
    message:
      'the caret tap was refused: text is selected (0 to 1 in UTF-16 offsets), so there is no caret to tap',
    state: 'case-mistake',
    attempts: 1,
  })
})

test('Scenario: A caret tap refused because the driver has no reliable origin sends no touch and ends on a driver fault', async (context) => {
  // A second editor of the field's size in Chrome's hierarchy.
  globalThis.gboardDevice.caretDump = CHROME_DUMP.replace(
    '</node>\n</hierarchy>',
    '  <node class="android.widget.EditText" package="com.android.chrome" resource-id="other" bounds="[21,1420][1063,2530]" />\n  </node>\n</hierarchy>',
  )

  const error = await settled(context, [{type: 'tapCaret'}])

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    caretTaps: globalThis.gboardDevice.caretTaps,
    state: driverRuns.at(-1)?.state,
  }).toEqual({
    message:
      "the caret tap was refused: 2 native nodes in the web view have the field's width of 1040 screen units, so the driver cannot tell which one is the field",
    caretTaps: [],
    state: 'faulted',
  })
})

test('Scenario: A caret tap that moved the selection fails the step, and the call, which sent input, ends inconclusive', async (context) => {
  globalThis.gboardDevice.caretTapMoves = 0

  const error = await settled(context, [
    {type: 'page', name: 'load', args: 'x'},
    {type: 'tapCaret'},
  ])

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    caretTaps: globalThis.gboardDevice.caretTaps,
    state: driverRuns.at(-1)?.state,
    attempts: globalThis.gboardDevice.attempt,
  }).toEqual({
    message: 'the caret tap moved the selection from 1 to 0',
    caretTaps: ['61,329'],
    state: 'inconclusive',
    attempts: 1,
  })
})

test('Scenario: A caret tap whose touch never ends in the field waits until the attempt stops it, says the tap was not observed, and is not retried', async (context) => {
  globalThis.gboardDevice.caretTapArrives = false

  const error = await settled(context, [{type: 'tapCaret'}])
  const run = driverRuns.at(-1)!
  // The attempt's deadline ends the call with its own error; the step's record says what the step saw.
  const directory = join(suiteSession().out, callDirectory(run)!)
  const name = directory.split('/').at(-2)!
  const records = JSON.parse(
    readFileSync(join(directory, `${name}.json`), 'utf8'),
  ).records as Array<{reason?: string}>

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    reason: records[0]?.reason,
    caretTaps: globalThis.gboardDevice.caretTaps,
    state: run.state,
  }).toEqual({
    message: expect.stringMatching(/^attempt .* timed out after 180s$/),
    reason: expect.stringContaining(
      'the tap was not observed in the field: no touch ended in it before the step was stopped',
    ),
    caretTaps: ['61,329'],
    state: 'inconclusive',
  })
})
