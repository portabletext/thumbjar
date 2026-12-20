import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {expect, test} from 'vitest'
import {
  KEYBOARD_TIP_BUTTON,
  keyboardTipButton,
  SAFARI_TIP_BUTTON,
} from './tips.ts'

/** The `name` of every element the `selector` matches in the source `fixture` holds. */
function matches(fixture: string, selector: string): string[] {
  const xml = readFileSync(
    new URL(`../fixtures/${fixture}.xml`, import.meta.url),
    'utf8',
  )
  const {document} = new JSDOM(xml, {contentType: 'application/xml'}).window
  const found = document.evaluate(
    selector,
    document,
    null,
    // ORDERED_NODE_SNAPSHOT_TYPE
    7,
    null,
  )
  return Array.from({length: found.snapshotLength}, (_, index) =>
    (found.snapshotItem(index) as Element).getAttribute('name'),
  ).filter((name) => name !== null)
}

test("the keyboard tip's selector finds the sheet's button, in the language iOS wrote it in", () => {
  expect(matches('ios-tips-ja', KEYBOARD_TIP_BUTTON)).toEqual(['続ける'])
})

test("Safari's tip selector finds the TipView's close button", () => {
  expect(matches('ios-tips-ja', SAFARI_TIP_BUTTON)).toEqual([
    'xmark.circle.fill',
  ])
  expect(matches('ios-tips-en', SAFARI_TIP_BUTTON)).toEqual([
    'xmark.circle.fill',
  ])
})

test('neither selector matches a simulator past its first use', () => {
  for (const fixture of ['ios-no-tips-ja', 'ios-no-tips-en']) {
    expect(matches(fixture, KEYBOARD_TIP_BUTTON)).toEqual([])
    expect(matches(fixture, SAFARI_TIP_BUTTON)).toEqual([])
  }
})

test('the keyboard tip is not another panel over the keyboard that has a button', () => {
  // A row in the keyboard's window with static text, a text view and a button, but not the sheet's
  // disabled body with the heading above it.
  expect(matches('ios-keyboard-panel', KEYBOARD_TIP_BUTTON)).toEqual([])
})

test('the keyboard tip parser finds what the selector finds on every fixture', () => {
  const fixtures: [string, string[]][] = [
    ['ios-tips-ja', ['続ける']],
    ['ios-ipad-pro-japanese-tip', ['続ける']],
    ['ios-tips-en', []],
    ['ios-no-tips-ja', []],
    ['ios-no-tips-en', []],
    ['ios-non-tip-continue', []],
    ['ios-keyboard-panel', []],
    ['ios-ipad-pro-japanese-after-tip', []],
  ]
  for (const [fixture, expected] of fixtures) {
    const xml = readFileSync(
      new URL(`../fixtures/${fixture}.xml`, import.meta.url),
      'utf8',
    )
    const parsed = keyboardTipButton(xml)?.attrs.name
    expect(matches(fixture, KEYBOARD_TIP_BUTTON)).toEqual(expected)
    expect(parsed === undefined ? [] : [parsed]).toEqual(expected)
  }
})
