import './short-field.ts'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {type Run} from 'thumbjar'
import {jar} from 'thumbjar/vitest'
import {expect, inject, test} from 'vitest'
import {readKeyMap} from '../../src/key-map.ts'
import {readSession} from '../../src/session.ts'
import {runSpecimen, SPECIMEN_TEST} from '../case-mistake/run-specimen.ts'

test('Scenario: The page removes the field on the last space', async (context) => {
  const session = readSession(process.env.THUMBJAR_SESSION!)!
  const cache = readKeyMap(session.keyMapFile)!.cacheFile
  expect(cache).not.toEqual(undefined)
  const run = await jar(context).page('dropOnSpace').thumb.type('ab ').run()
  const step = run.steps[1]
  expect(step?.type).toBe('type')
  expect(step?.status).toBe('done')
  expect(step?.stateAfter).toEqual({field: 'removed'})
  expect(
    step?.events
      .filter((event) => event.type === 'keydown')
      .map((event) => event.key),
  ).toContain(' ')
  expect(existsSync(cache!)).toBe(true)
})

// The keyboard starts with Shift on even after loaded text, because it reads the field's text only on a
// native selection change, so it types "The".

test('Scenario: Typing the after existing text', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('the')
    .space()
    .run()

  // Safari keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('xThe ')
})

test('Scenario: Typing the after existing text, after a tap on the caret', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.tapCaret()
    .keys('the')
    .space()
    .run()

  // The tap is a native selection change, so the keyboard reads the `x` before the caret and leaves Shift
  // off: its first letter is a lowercase `t`. Space then lets autocorrect replace the word, which CI saw
  // turn `xthe` into `xylem`, so the case reads the letter the keyboard sent, not the field's text.
  const typed = run.steps[2]?.events.find(
    (event) => event.type === 'beforeinput',
  )
  expect(typed?.data).toEqual('t')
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

  // Safari puts the caret at the edge of the word under the touch, which is before the `w` for a touch on
  // its middle. Space lets autocorrect change the word, so the case reads the first letter the keyboard
  // sent, which says where it typed, not the field's text.
  expect({
    tapped: run.steps[1]?.selectionAfter,
    typed: run.steps[2]?.events.find((event) => event.type === 'beforeinput')
      ?.data,
  }).toEqual({tapped: {anchor: 6, focus: 6}, typed: 'n'})
})

test('Scenario: A long press on the r of hello world places the caret after world', async (context) => {
  const run = await jar(context)
    .page('load', 'hello world')
    .thumb.longPress(8)
    .run()

  // On an iPhone, touch and hold in editable text shows the magnifier and places the insertion point; it
  // selects no word, as Android does.
  expect(run.steps[1]?.selectionAfter).toEqual({anchor: 11, focus: 11})
})

test('Scenario: A tap deep in a long text, after the page scrolled it into view, lands on it', async (context) => {
  // After a scroll the field starts above the screen, and Safari's content starts below its bar, not at the
  // web view's top. The P0 probe mapped this tap from the web view's top and it landed at 155.
  const run = await jar(context)
    .page('load', LONG_TEXT)
    .page('scroll', 400)
    .thumb.tap(400)
    .run()

  expect(run.steps[2]?.selectionAfter).toEqual({anchor: 400, focus: 400})
})

// The simulator sometimes takes a double tap as two taps that only place the caret: about 4 in 100 in the
// probes. The step then fails saying it selected no text, so these accept that refusal or the selection, and
// nothing else.
const NO_TEXT_SELECTED =
  /^the double tap at 8 selected no text: the caret is at \d+ after it\n/

test('Scenario: A double tap selects brave', async (context) => {
  const outcome = await jar(context)
    .page('load', 'hello brave new world')
    .thumb.doubleTap(8)
    .run()
    .then(
      (run) => run.steps[1]?.selectionAfter,
      (error: unknown) => (error instanceof Error ? error.message : error),
    )

  expect(
    typeof outcome === 'string' && NO_TEXT_SELECTED.test(outcome)
      ? 'refused'
      : outcome,
  ).toBeOneOf(['refused', {anchor: 6, focus: 11}])
})

test('Scenario: Annotate receives the touch with brave selected', async (context) => {
  const outcome = await jar(context)
    .page('controls')
    .page('load', 'hello brave new world')
    .thumb.doubleTap(8)
    .tapPage('#annotate')
    .run()
    .then(
      (run) => run.state,
      (error: unknown) => (error instanceof Error ? error.message : error),
    )

  expect(
    typeof outcome === 'string' && NO_TEXT_SELECTED.test(outcome)
      ? 'refused'
      : outcome,
  ).toBeOneOf(['refused', {id: 'annotate', anchor: 6, focus: 11}])
})

test("Scenario: Safari's tip was not on screen when the first tap landed", () => {
  const file = join(
    inject('thumbjarOutDir') ?? 'out',
    'ios-en-US/typing-the-after-existing-text/1/typing-the-after-existing-text.json',
  )
  // The driver call of the test above wrote this, with what was over the page at its first tap on the
  // field. Safari shows a one-time tip on a simulator nobody has used yet, and a tap that lands on the
  // tip's popover does not reach the field, so the session starts Safari with the tips off.
  const tip = existsSync(file)
    ? (
        JSON.parse(readFileSync(file, 'utf8')) as {
          firstTap?: {safariTip?: string}
        }
      ).firstTap?.safariTip
    : `${file} is not there, so the test above made no driver call`

  expect(tip).toEqual('not on screen')
})

test('Scenario: The simulator still holds the keyboards the run set up', () => {
  const file = join(inject('thumbjarOutDir') ?? 'out', 'sim.txt')
  // `thumbjar run` writes sim.txt once it has read the keyboard list back off the booted simulator, and fails
  // the run before any test when iOS rewrote it. A plain `vitest run` prepares no simulator and writes none.
  const sim = existsSync(file)
    ? readFileSync(file, 'utf8').split('\n')
    : [`${file} is not there, so this was not a \`thumbjar run\``]

  expect(sim).toContain('settled yes')
})

// A type step taps each character's key from the map setup walked, so "1" and "?" come from the number and
// symbol pages. It types the case given, so the keyboard's starting Shift does not capitalise "the".
test('Scenario: Typing text with a digit and a symbol', async (context) => {
  const run = await jar(context).page('load', 'x').thumb.type('the 1?').run()

  expect(run.text?.replaceAll(' ', ' ')).toEqual('xthe 1?')
})

/** Every line break the run recorded, which Return on the field adds. */
function lineBreaks(run: Run): unknown[] {
  return run.events
    .filter((event) => event.type === 'input')
    .map((event) => event.inputType)
    .filter(
      (inputType) =>
        inputType === 'insertParagraph' || inputType === 'insertLineBreak',
    )
}

// Delete removes the last letter typed, and Return then adds one line break after what is left.
test('Scenario: Deleting a letter, then pressing Return', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.type('ab')
    .backspace()
    .enter()
    .run()

  expect({
    text: run.text?.replaceAll('\u00a0', ' '),
    lineBreaks: lineBreaks(run).length,
  }).toEqual({text: 'xa', lineBreaks: 1})
})

test('Scenario: A caret tap with text selected is refused as a mistake in the case and fails its file, even when caught', async ({
  signal,
}) => {
  // A child `vitest run` of the specimen takes its turn on this row's prepared device, so no second
  // `thumbjar run` and none of its records land in this row's.
  const specimen = await runSpecimen('ios', signal)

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
