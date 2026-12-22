import './short-field.ts'
import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'
import {ATTEMPT_SECONDS} from '../../src/device/budget.ts'
import {
  Device,
  EVENT_DRAIN_MS,
  type EventWaitTimeout,
} from '../../src/device/u2.ts'
import {pyRepr, runAbortable, withDeadline} from '../../src/device/util.ts'
import {packageKeys} from '../../src/gboard/hierarchy.ts'
import {closeChrome, openKeyboard} from '../../src/gboard/typing.ts'
import {readSession} from '../../src/session.ts'
import {runSpecimen, SPECIMEN_TEST} from '../case-mistake/run-specimen.ts'

test('Scenario: Typing kyou twice into an empty field', async (context) => {
  const run = await jar(context)
    .thumb.keys('kyou')
    .space()
    .keys('kyou')
    .space()
    .run()

  // Chrome ends a plain `contenteditable` with a non-breaking space, and sometimes drops it.
  expect(run.text).toBeOneOf(['Kyou kyou ', 'Kyou kyou ', 'Kyou kyou'])
})

test('Scenario: Typing kyou twice after existing text', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('kyou')
    .space()
    .keys('kyou')
    .space()
    .run()

  expect(run.text).toBeOneOf(['xkyou kyou ', 'xkyou kyou ', 'xkyou kyou'])
})

test('Scenario: Typing the after existing text, after a tap on the caret', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.tapCaret()
    .keys('the')
    .space()
    .run()

  // Gboard reads the field's text on any selection change, so it types the same with or without the tap.
  expect(run.text).toBeOneOf(['xthe ', 'xthe ', 'xthe'])
})

test('Scenario: Typing into an empty middle block after a tap on its caret', async (context) => {
  const run = await jar(context)
    .page('emptyBlock')
    .thumb.tapCaret()
    .type('x')
    .run()

  expect(run.steps[0]?.selectionAfter).toEqual({anchor: 1, focus: 1})
  expect(run.steps[1]?.selectionAfter).toEqual(run.steps[0]?.selectionAfter)
  expect(run.steps[2]?.stateAfter).toEqual(['a', 'x', 'b'])
})

/** 400 numbered words, far longer than the screen above the keyboard, as the P0 probe loaded. */
const LONG_TEXT = Array.from(
  {length: 400},
  (_, index) => `w${String(index).padStart(3, '0')}`,
).join(' ')

test('Scenario: Typing new after a tap on the w of hello world', async (context) => {
  const run = await jar(context)
    .page('load', 'hello world')
    .thumb.tap(6)
    .type('new ')
    .run()

  // Chrome puts the caret at the boundary nearest the touch, which is after the `w` for a touch on its middle.
  // The type step's first letter says where the keyboard typed, whatever it then did to the word.
  expect({
    tapped: run.steps[1]?.selectionAfter,
    typed: run.steps[2]?.events.find((event) => event.type === 'beforeinput')
      ?.data,
  }).toEqual({tapped: {anchor: 7, focus: 7}, typed: 'n'})
})

test('Scenario: A long press on the r of hello world selects world', async (context) => {
  const run = await jar(context)
    .page('load', 'hello world')
    .thumb.longPress(8)
    .run()

  expect(run.steps[1]?.selectionAfter).toEqual({anchor: 6, focus: 11})
})

test('Scenario: A tap deep in a long text, after the page scrolled it into view, lands on it', async (context) => {
  const run = await jar(context)
    .page('load', LONG_TEXT)
    .page('scroll', 400)
    .thumb.tap(400)
    .run()

  expect(run.steps[2]?.selectionAfter).toEqual({anchor: 400, focus: 400})
})

test('Scenario: A double tap selects brave', async (context) => {
  const run = await jar(context)
    .page('load', 'hello brave new world')
    .thumb.doubleTap(8)
    .run()

  expect(run.steps[1]?.selectionAfter).toEqual({anchor: 6, focus: 11})
})

test('Scenario: Annotate receives the touch with brave selected', async (context) => {
  const run = await jar(context)
    .page('controls')
    .page('load', 'hello brave new world')
    // `controls` moves the focused field down. Chrome brings it back into view on the next touch, and a word
    // selected while that pan runs often collapses to its end, so a plain tap takes the pan first.
    .thumb.tap(0)
    .doubleTap(8)
    .tapPage('#annotate')
    .run()

  expect(run.state).toEqual({id: 'annotate', anchor: 6, focus: 11})
})

test('Scenario: Typing symbols and letters as text', async (context) => {
  const run = await jar(context).thumb.type('# **bold** (x)!').run()

  // Chrome keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('# **bold** (x)!')
})

test('Scenario: Typing Hello. world ABC as text in its case, after a sentence where Gboard capitalises by itself and across consecutive capitals', async (context) => {
  const run = await jar(context).thumb.type('Hello. world ABC').run()

  // Space after `.` leaves the symbol page by itself, and a Space typed first on it does not.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('Hello. world ABC')
})

test('Scenario: Typing hello as text at the start of an empty field, where Gboard capitalises by itself', async (context) => {
  const run = await jar(context).thumb.type('hello').run()

  expect(run.text).toEqual('hello')
})

test('Scenario: Typing =€ from Gboard symbol pages', async (context) => {
  const run = await jar(context).thumb.type('=€').run()
  expect(run.text).toBe('=€')
})

const GBOARD = 'com.google.android.inputmethod.latin'

test('Scenario: afterTap on a delivers a Gboard accessibility event within a second of the tap', async (context) => {
  // The page and keyboard `thumbjar run` prepared, which the global setup checked against the project's.
  const session = readSession(process.env.THUMBJAR_SESSION!)!
  const devices: Device[] = []
  try {
    // One attempt's bound, as `jar(context).run()` gives each of its attempts.
    await runAbortable(context.signal, () =>
      withDeadline('event smoke test', ATTEMPT_SECONDS, async () => {
        const device = await openKeyboard(
          'event-smoke',
          {
            url: session.pageUrl,
            keyboard: session.keyboard,
            out: session.out,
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

test('Scenario: A caret tap with text selected is refused as a mistake in the case and fails its file, even when caught', async ({
  signal,
}) => {
  // A child `vitest run` of the specimen takes its turn on this row's prepared device, so no second
  // `thumbjar run` and none of its records land in this row's.
  const specimen = await runSpecimen('android', signal)

  expect(specimen.exitCode).toEqual(1)
  expect(specimen.output).toContain('A call ended as a mistake in the case')
  expect(specimen.output).toContain(
    'the caret tap was refused: text is selected (0 to 11 in UTF-16 offsets)',
  )
  // Vitest passed the test, which caught the refusal: only the file's gate failed.
  expect(specimen.tests.map(({name, state}) => ({name, state}))).toEqual([
    {name: SPECIMEN_TEST, state: 'passed'},
  ])
  // One call, matched to its test by id, with no key sent.
  expect(specimen.calls).toHaveLength(1)
  expect(specimen.tests[0]?.calls).toEqual([specimen.calls[0]?.id])
  expect({
    state: specimen.calls[0]?.state,
    outcome: specimen.calls[0]?.outcome,
    diverged: specimen.calls[0]?.firstDivergingStep?.type,
    keys: specimen.calls[0]?.firstDivergingStep?.keys,
  }).toEqual({
    state: 'case-mistake',
    outcome: 'failed',
    diverged: 'tapCaret',
    keys: [],
  })
})
