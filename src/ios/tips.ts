import {parseXml, type XmlNode} from '../gboard/hierarchy.ts'

/**
 * The one-time tips iOS and Safari put over the keyboard on a simulator nobody has used yet. Each is the
 * dismiss button's XPath, which the session checks for existence and clicks. The keyboard tip also has a
 * parser, which the key-map walk uses on the sources it already reads.
 */

/**
 * The button that dismisses iOS's one-time keyboard tip, a sheet over the keyboard holding a heading, a
 * body and that button. It is matched by that shape, not by the button's name, which iOS writes in the
 * simulator's own language: 'Continue' in English, 続ける in Japanese, and one per language iOS ships.
 * The body is the sheet's own text and takes no input, which is what tells it from a panel that sits over
 * the keyboard to be typed into, such as an autofill row, whose text view is enabled.
 */
export const KEYBOARD_TIP_BUTTON =
  '//XCUIElementTypeWindow[.//XCUIElementTypeKeyboard]//XCUIElementTypeOther[XCUIElementTypeStaticText and XCUIElementTypeTextView[@enabled="false"]]/XCUIElementTypeButton'

/**
 * The same button as `KEYBOARD_TIP_BUTTON`, found in a source already read: in the keyboard's window, a
 * direct child of an Other that holds a heading and a body with `enabled="false"`. Both match within the
 * nearest window, and iOS sources do not nest windows, so they agree.
 */
export function keyboardTipButton(xml: string): XmlNode | undefined {
  if (!xml.includes('XCUIElementTypeTextView')) {
    return undefined
  }
  const ancestors: XmlNode[] = []
  const keyboards = new Set<XmlNode>()
  const headings = new Set<XmlNode>()
  const bodies = new Set<XmlNode>()
  const buttons: {window: XmlNode; sheet: XmlNode; button: XmlNode}[] = []
  for (const node of parseXml(xml)) {
    ancestors.length = node.depth
    const parent = ancestors.at(-1)
    ancestors.push(node)
    const window = ancestors.findLast(
      ({tag}) => tag === 'XCUIElementTypeWindow',
    )
    if (!window) {
      continue
    }
    if (node.tag === 'XCUIElementTypeKeyboard') {
      keyboards.add(window)
    }
    if (parent?.tag !== 'XCUIElementTypeOther') {
      continue
    }
    if (node.tag === 'XCUIElementTypeStaticText') {
      headings.add(parent)
    } else if (
      node.tag === 'XCUIElementTypeTextView' &&
      node.attrs.enabled === 'false'
    ) {
      bodies.add(parent)
    } else if (node.tag === 'XCUIElementTypeButton') {
      buttons.push({window, sheet: parent, button: node})
    }
  }
  return buttons.find(
    ({window, sheet}) =>
      keyboards.has(window) && headings.has(sheet) && bodies.has(sheet),
  )?.button
}

/** The close button of Safari's one-time tip, inside the TipView its popover holds. */
export const SAFARI_TIP_BUTTON =
  '//XCUIElementTypeOther[@name="TipView"]/XCUIElementTypeButton'
