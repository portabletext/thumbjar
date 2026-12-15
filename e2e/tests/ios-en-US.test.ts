import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {type Run} from 'thumbjar'
import {jar} from 'thumbjar/vitest'
import {expect, inject, test} from 'vitest'

// "the" is a word the iOS keyboard's autocorrect leaves alone. The keyboard starts with Shift on even after
// loaded text, because it reads the field's text only on a native selection change, so it types "The".

test('Scenario: Typing the after existing text', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('the')
    .space()
    .run()

  // Safari keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('xThe ')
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
