import {expectConversionRowGone, expectFailure, jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'
import {compositionstartPerStep, nestedCompositions} from './composition.ts'

test('Scenario: Converting kyou to 今日 twice', async (context) => {
  const run = await jar(context)
    .thumb.keys('kyou')
    .pick('今日')
    .keys('kyou')
    .pick('今日')
    .run()

  expect({
    text: run.text,
    nested: nestedCompositions(run),
    compositionstartPerStep: compositionstartPerStep(run),
  }).toEqual({text: '今日今日', nested: 0, compositionstartPerStep: [1, 1]})
})

test.fails('Scenario: The conversion row is no longer shown after wrapping the reading in bold', async (context) => {
  await expectConversionRowGone(context)
    .thumb.keys('kyou')
    .page('wrapComposing')
    .thumb.keys('')
    .pick('今日')
    .run()
})

test.fails('Scenario: A second composition starts after wrapping the reading', async (context) => {
  await expectFailure(context, {kind: 'composition-split'})
    .page('load', 'foo')
    .thumb.keys('kyo')
    .page('wrapComposing')
    .thumb.keys('u')
    .pick('今日')
    .run()
})

test('Scenario: Continuing the reading after a noop page step', async (context) => {
  const run = await jar(context)
    .page('load', 'foo')
    .thumb.keys('kyo')
    .page('noop')
    .thumb.keys('u')
    .pick('今日')
    .run()
  expect(run.text).toBe('foo今日')
  expect(compositionstartPerStep(run)).toEqual([0, 1, 0, 0])
})

test('Scenario: Composing kyou', async (context) => {
  const run = await jar(context).thumb.keys('kyou').run()

  expect({
    text: run.text,
    nested: nestedCompositions(run),
    compositionstartPerStep: compositionstartPerStep(run),
  }).toEqual({text: 'きょう', nested: 0, compositionstartPerStep: [1]})
})

// `°` and `§` are on the bottom row of the 記号キーボード panel, which its grid cuts off until it is scrolled.
test('Scenario: Typing symbols as text, from the number pad and the 記号キーボード panel', async (context) => {
  const run = await jar(context).thumb.type('#*@ (1)°§').run()

  // Chrome keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll('\u00a0', ' ')).toEqual('#*@ (1)°§')
})

// The planted bug: after `plantBeforeinputBug` the page appends every `beforeinput` `data` to its own
// text, which drifts from what Gboard composes. The composition is left open, so no candidate is required
// and the run cannot end on a missing one: only the assertion can fail, which `test.fails` expects.
test.fails('Scenario: Composing kyou in a field that handles input in beforeinput', async (context) => {
  const run = await jar(context)
    .page('plantBeforeinputBug')
    .thumb.keys('kyou')
    .run()

  expect({
    text: run.text,
    nested: nestedCompositions(run),
    compositionstartPerStep: compositionstartPerStep(run),
  }).toEqual({text: 'きょう', nested: 0, compositionstartPerStep: [0, 1]})
})

// The 一般 tab labels these keys by glyph. Full-width punctuation such as `！` and `「` has no key on Japanese Gboard.
test('Scenario: Typing €℃™ from the 一般 tab of the symbol panel', async (context) => {
  const run = await jar(context).thumb.type('€℃™').run()
  expect(run.text).toBe('€℃™')
})
