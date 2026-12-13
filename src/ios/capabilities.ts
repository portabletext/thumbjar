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

/** The simulator a session opens on: its UDID and the iOS it runs. */
export type Simulator = {
  udid?: string | undefined
  iosVersion?: string | undefined
}

/**
 * The capabilities a session on `simulator` opens with. A call takes the simulator from the session
 * `thumbjar run` wrote, so it opens the one the run prepared whatever the process's own environment names;
 * a stage of the run itself passes what the run chose.
 */
export function safariCapabilities(simulator: Simulator) {
  return {
    'platformName': 'iOS',
    'browserName': 'Safari',
    'appium:automationName': 'XCUITest',
    'appium:udid': simulator.udid,
    'appium:platformVersion': simulator.iosVersion,
    'appium:nativeWebTap': true,
    'appium:connectHardwareKeyboard': false,
    'appium:wdaLaunchTimeout': WDA_LAUNCH_MS,
    'appium:newCommandTimeout': 300,
    'appium:webviewConnectTimeout': 30_000,
    'appium:safariIgnoreFraudWarning': true,
    'appium:processArguments': {args: [...TIPS_OFF]},
  } as WebdriverIO.Capabilities
}

/** The simulator `env` names, as `thumbjar run` passes it to the stages that share its environment. */
export function simulatorOf(env: NodeJS.ProcessEnv): Simulator {
  return {udid: env.THUMBJAR_IOS_UDID, iosVersion: env.THUMBJAR_IOS_VERSION}
}

/** Where an Appium server listens, as WebdriverIO's `remote` takes it. */
export type AppiumEndpoint = {
  protocol: string
  hostname: string
  port: number
  path: string
}

/** Where `thumbjar setup ios` installs Appium, and where `thumbjar run` looks for one already running. */
export const APPIUM_URL = 'http://127.0.0.1:4723'

/**
 * `url` split into what `remote` takes, or the default Appium endpoint when it is absent. A session opens
 * on the server `thumbjar run` found or started, which the session names, rather than on a fixed port.
 */
export function appiumEndpoint(url = APPIUM_URL): AppiumEndpoint {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(
      `thumbjar cannot read the Appium address ${url} from the device session.`,
    )
  }
  return {
    protocol: parsed.protocol.replace(/:$/, ''),
    hostname: parsed.hostname,
    port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
    path: parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/$/, ''),
  }
}
