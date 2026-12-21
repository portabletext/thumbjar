import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {jar, jarTarget} from 'thumbjar/vitest'
import {expect, inject, test} from 'vitest'

test('Scenario: Typing the after existing text', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('the')
    .space()
    .run()

  expect(run.text?.replaceAll('\u00a0', ' ')).toMatch(/^x[Tt]he $/)
})

test('Scenario: Safari reports a Mac identity with multiple touch points on the tablet', async (context) => {
  expect(jarTarget()).toEqual({
    device: 'ios',
    keyboard: 'en-US',
    form: 'tablet',
  })
  const run = await jar(context).page('identity').run()
  const identity = JSON.parse(run.text ?? '') as {
    userAgent: string
    platform: string
    maxTouchPoints: number
  }

  expect(identity.userAgent).toContain('Macintosh')
  expect(identity.userAgent).not.toMatch(/iPad|iPhone/)
  expect(identity.platform).toBe('MacIntel')
  expect(identity.maxTouchPoints).toBeGreaterThan(1)
})

test('Scenario: Typing text with a digit and a symbol', async (context) => {
  const run = await jar(context).page('load', 'x').thumb.type('the 1?').run()

  expect(run.text?.replaceAll('\u00a0', ' ')).toBe('xthe 1?')
})

test('Scenario: Deleting a letter, then pressing Return', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.type('ab')
    .backspace()
    .enter()
    .run()

  expect(run.text).toBe('xa')
  expect(
    run.events.filter(
      (event) =>
        event.type === 'input' &&
        (event.inputType === 'insertParagraph' ||
          event.inputType === 'insertLineBreak'),
    ),
  ).toHaveLength(1)
})

test('Scenario: Typing the after a tap on the caret', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.tapCaret()
    .keys('the')
    .run()

  expect(run.steps[1]?.selectionAfter).toEqual({anchor: 1, focus: 1})
  expect(run.text).toMatch(/^x[Tt]he$/)
})

test.fails('Scenario: Deleting a letter in a field that only appends beforeinput data', async (context) => {
  const run = await jar(context)
    .page('plantBeforeinputBug')
    .thumb.type('ab')
    .backspace()
    .run()

  expect(run.text).toBe('a')
})

test("Scenario: Safari's tip was not on screen when the first tap landed", () => {
  const file = join(
    inject('thumbjarOutDir') ?? 'out',
    'ios-tablet-en-US/typing-the-after-existing-text/1/typing-the-after-existing-text.json',
  )
  const call = JSON.parse(readFileSync(file, 'utf8')) as {
    firstTap?: {safariTip?: string}
  }

  expect(call.firstTap?.safariTip).toBe('not on screen')
})

test('Scenario: The simulator still holds the keyboards the run set up', () => {
  const file = join(inject('thumbjarOutDir') ?? 'out', 'sim.txt')

  expect(readFileSync(file, 'utf8').split('\n')).toContain('settled yes')
})
