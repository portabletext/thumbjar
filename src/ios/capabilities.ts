import {WDA_LAUNCH_MS} from './budget.ts'

/**
 * The iOS keyboard's autocorrect and predictive text, on as on a person's phone. They are WebDriverAgent settings, not
 * capabilities, and WebDriverAgent turns both off when it starts, so the session applies them after it opens.
 */
export const keyboardSettings = {
  keyboardAutocorrection: true,
  keyboardPrediction: true,
} as const

/**
 * Safari's one-time tips, off before Safari starts. TipKit reads `com.apple.TipKit.HideAllTips` out of the
 * app's own defaults as the app launches, and a launch argument named after a default is such a value, which
 * is how Apple's own "make sure that no tips show" switch is given (WWDC23 session 10229). Written into the
 * defaults instead it would reach Safari only on the next launch, and Appium launches Safari itself.
 *
 * The XCUITest driver appends Safari's own preference arguments to these rather than replacing them
 * (`applySafariStartupArgs` in `lib/device/real-device-management.ts`), and passes the list to
 * WebDriverAgent as the session's `arguments`, which it sets as `XCUIApplication.launchArguments` right
 * before it launches Safari (`FBSessionCommands.m`).
 */
const TIPS_OFF = ['-com.apple.TipKit.HideAllTips', '1']

/**
 * `env` names the simulator the session opens on. A test worker reads its own environment, which `thumbjar run`
 * gave it; a stage of the run reads the run's, which the test worker's comes from.
 */
export function safariCapabilities(env: NodeJS.ProcessEnv = process.env) {
  return {
    'platformName': 'iOS',
    'browserName': 'Safari',
    'appium:automationName': 'XCUITest',
    'appium:udid': env.THUMBJAR_IOS_UDID,
    'appium:platformVersion': env.THUMBJAR_IOS_VERSION,
    'appium:nativeWebTap': true,
    'appium:connectHardwareKeyboard': false,
    'appium:wdaLaunchTimeout': WDA_LAUNCH_MS,
    'appium:newCommandTimeout': 300,
    'appium:webviewConnectTimeout': 30_000,
    'appium:safariIgnoreFraudWarning': true,
    'appium:processArguments': {args: [...TIPS_OFF]},
  } as WebdriverIO.Capabilities
}
