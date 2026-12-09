/**
 * The one-time tips iOS and Safari put over the keyboard on a simulator nobody has used yet. Each is the
 * dismiss button's XPath, which the session checks for existence and clicks.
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

/** The close button of Safari's one-time tip, inside the TipView its popover holds. */
export const SAFARI_TIP_BUTTON =
  '//XCUIElementTypeOther[@name="TipView"]/XCUIElementTypeButton'
