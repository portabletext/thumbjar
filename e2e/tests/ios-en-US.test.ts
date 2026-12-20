import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {type Run} from 'thumbjar'
import {jar} from 'thumbjar/vitest'
import {expect, inject, test} from 'vitest'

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
    .thumb.doubleTap(8)
    .tapPage('#annotate')
    .page('readButton')
    .run()

  expect(run.state).toEqual({id: 'annotate', anchor: 6, focus: 11})
})

test('Scenario: Two matches refuse a page tap even with one off screen', async (context) => {
  await expect(jar(context).thumb.tapPage('.dup').run()).rejects.toThrow(
    /refused: .*matched 2 elements[\s\S]*tapPage: failed .*, keys none/,
  )
})

test('Scenario: The menu covers the lower button', async (context) => {
  await expect(
    jar(context)
      .page('controls')
      .page('load', 'hello brave new world')
      .thumb.doubleTap(8)
      .tapPage('#annotate-under')
      .run(),
  ).rejects.toThrow(/refused: .*menu[\s\S]*tapPage: failed .*, keys none/)

  const file = join(
    inject('thumbjarOutDir') ?? 'out',
    'ios-en-US/the-menu-covers-the-lower-button/1/the-menu-covers-the-lower-button.json',
  )
  const artifact = JSON.parse(readFileSync(file, 'utf8')) as {
    records: Run['steps']
  }
  expect(artifact.records[3]?.stateAfter).toEqual({touch: null})
})

test('Scenario: A tap past the last grapheme fails as a mistake in the case, without touching', async (context) => {
  const error = await jar(context)
    .page('load', 'hello world')
    .thumb.tap(11)
    .run()
    .then(
      () => undefined,
      (error: unknown) => error,
    )

  const [message, , ...steps] = String(
    error instanceof Error ? error.message : error,
  ).split('\n')
  expect({message, tap: steps[1]}).toEqual({
    message:
      "the tap at 11 was refused: the field's text has 11 graphemes, so there is no grapheme 11",
    tap: expect.stringMatching(/^ {2}2\. tap: failed .*, keys none$/),
  })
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
