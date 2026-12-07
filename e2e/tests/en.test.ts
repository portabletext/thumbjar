import {runOnDevice} from 'thumbjar'
import {expect, inject, test} from 'vitest'
import {ATTEMPT_SECONDS} from '../../src/device/budget.ts'
import {pagePort, pageUrl} from '../../src/device/page-url.ts'
import {
  Device,
  EVENT_DRAIN_MS,
  type EventWaitTimeout,
} from '../../src/device/u2.ts'
import {pyRepr, runAbortable, withDeadline} from '../../src/device/util.ts'
import {packageKeys} from '../../src/gboard/hierarchy.ts'
import {closeChrome, openKeyboard} from '../../src/gboard/typing.ts'

test('Scenario: Typing kyou twice into an empty field', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
    ],
  })

  // Chrome ends a plain `contenteditable` with a non-breaking space, and sometimes drops it.
  expect(run.text).toBeOneOf(['Kyou kyou ', 'Kyou kyou ', 'Kyou kyou'])
})

test('Scenario: Typing kyou twice after existing text', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'page', action: 'load', args: 'x'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'compose', letters: 'kyou', commit: 'space'},
    ],
  })

  expect(run.text).toBeOneOf(['xkyou kyou ', 'xkyou kyou ', 'xkyou kyou'])
})

test('Scenario: Typing symbols and letters as text', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: '# **bold** (x)!', commit: 'none'}],
  })

  // Chrome keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('# **bold** (x)!')
})

test('Scenario: Typing Hello. world ABC as text in its case, after a sentence where Gboard capitalises by itself and across consecutive capitals', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: 'Hello. world ABC', commit: 'none'}],
  })

  // Space after `.` leaves the symbol page by itself, and a Space typed first on it does not.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('Hello. world ABC')
})

test('Scenario: Typing hello as text at the start of an empty field, where Gboard capitalises by itself', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: 'hello', commit: 'none'}],
  })

  expect(run.text).toEqual('hello')
})

test('Scenario: Typing =€ from Gboard symbol pages', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', text: '=€', commit: 'none'}],
  })
  expect(run.text).toBe('=€')
})

const GBOARD = 'com.google.android.inputmethod.latin'

test('Scenario: afterTap on a delivers a Gboard accessibility event within a second of the tap', async (context) => {
  const config = inject('thumbjar')!
  const devices: Device[] = []
  try {
    // One attempt's bound, as `runOnDevice` gives each of its attempts.
    await runAbortable(context.signal, () =>
      withDeadline('event smoke test', ATTEMPT_SECONDS, async () => {
        const device = await openKeyboard(
          'event-smoke',
          {
            url: pageUrl(config.page, pagePort()),
            keyboard: 'en',
            out: inject('thumbjarOutDir') ?? 'out',
          },
          async () => {
            const connected = await Device.connect()
            devices.push(connected)
            return connected
          },
          {},
        )
        const xml = await device.dumpHierarchy()
        const keys = packageKeys(xml, GBOARD)
        const a = keys.get('a') ?? keys.get('A')
        if (a === undefined) {
          throw new Error(`no a key, labels: ${pyRepr([...keys.keys()])}`)
        }
        // `afterTap` arms, taps and polls under one 1000 ms absolute deadline, then gives one last read up to
        // `EVENT_DRAIN_MS` for the events Gboard recorded meanwhile. An `until` that never matches lets the
        // wait run to the bound and returns the events it collected in the `EventWaitTimeout`. The host
        // measurement around it rejects a listener whose wait drifts past the bound and that read, however
        // slowly the transport answered.
        const BOUND_MS = 1000
        const started = Date.now()
        const error = await device
          .afterTap('event-smoke a', a, () => undefined, {timeoutMs: BOUND_MS})
          .catch((error: unknown) => error)
        const elapsed = Date.now() - started
        expect((error as Error | undefined)?.name).toEqual('EventWaitTimeout')
        expect(
          elapsed,
          `afterTap resolved within ${BOUND_MS} ms of the arm and ${EVENT_DRAIN_MS} ms of the last read`,
        ).toBeLessThanOrEqual(BOUND_MS + EVENT_DRAIN_MS + 50)
        expect(
          (error as EventWaitTimeout).events,
          'Gboard events within one second of the tap on a',
        ).toBeGreaterThan(0)
      }),
    )
  } finally {
    await closeChrome().catch(() => {})
    for (const device of devices) {
      await device.close().catch(() => {})
    }
  }
})
