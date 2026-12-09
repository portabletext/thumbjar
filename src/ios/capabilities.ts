import {WDA_LAUNCH_MS} from './budget.ts'

/**
 * The iOS keyboard's autocorrect and predictive text, on as on a person's phone. They are WebDriverAgent settings, not
 * capabilities, and WebDriverAgent turns both off when it starts, so the session applies them after it opens.
 */
export const keyboardSettings = {
  keyboardAutocorrection: true,
  keyboardPrediction: true,
} as const

export function safariCapabilities() {
  return {
    'platformName': 'iOS',
    'browserName': 'Safari',
    'appium:automationName': 'XCUITest',
    'appium:udid': process.env.THUMBJAR_IOS_UDID,
    'appium:platformVersion': process.env.THUMBJAR_IOS_VERSION,
    'appium:nativeWebTap': true,
    'appium:connectHardwareKeyboard': false,
    'appium:wdaLaunchTimeout': WDA_LAUNCH_MS,
    'appium:newCommandTimeout': 300,
    'appium:webviewConnectTimeout': 30_000,
    'appium:safariIgnoreFraudWarning': true,
  } as WebdriverIO.Capabilities
}
