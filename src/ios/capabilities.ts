import {WDA_LAUNCH_MS} from './budget.ts'

/**
 * The iOS keyboard's autocorrect and predictive text, on as on a person's phone. They are WebDriverAgent settings, not
 * capabilities, and WebDriverAgent turns both off when it starts, so the session applies them after it opens.
 */
export const keyboardSettings = {
  keyboardAutocorrection: true,
  keyboardPrediction: true,
} as const

/** The simulator a session opens on and the prebuilt runner, if any, selected by the run. */
export type Simulator = {
  udid?: string | undefined
  iosVersion?: string | undefined
  wdaPath?: string | undefined
}

/**
 * The capabilities a session on `simulator` opens with. A call takes the simulator from the session
 * `thumbjar run` wrote, so it opens the one the run prepared whatever the process's own environment names;
 * a stage of the run itself passes what the run chose.
 *
 * With a prepared runner, Appium installs and launches that app without building WebDriverAgent. Without
 * one, including on an external server, the driver keeps its own launch defaults.
 *
 * No `appium:processArguments`: Safari's tips are off because `thumbjar run` wrote TipKit's switch into the
 * simulator before Appium was there to launch Safari (`src/run/ios/backend.ts`), not because the session
 * asks for launch arguments.
 *
 * No `appium:safariIgnoreFraudWarning`, so Safari's fraudulent-website warning stays as Safari has it. With it,
 * the driver both launched Safari with `-WarnAboutFraudulentWebsites 0` and, at the start of every session, looked
 * up Safari's data container and wrote that preference into its plist. That step has no deadline and took 142 to
 * 424 s on 4 of 47 first sessions after boot (debug-logged device runs), which of its two parts is not known.
 * thumbjar's own pages are local and never need the warning off.
 *
 * The XCUITest driver hands WebDriverAgent the arguments a session asks for as `XCUIApplication.launchArguments`
 * and relaunches Safari with them. Sessions carrying a non-default list lost the remote debugger's web
 * application in 7 of 66 warm sessions, against 0 of 250 without, and `POST /session` then answers 500 with
 * "the remote debugger did not report any active web applications".
 *
 * `appium:noReset` keeps Safari running between sessions. Without it the XCUITest driver's start-of-session
 * reset relaunched Safari for every session after the first (DELETE ended it, the next POST launched it
 * again), and Safari sometimes did not register with Web Inspector after a relaunch. With it, which also
 * makes WebDriverAgent neither terminate nor force-launch the app, Safari kept the same process across
 * sessions: 0 attach failures in 18 re-attaches against 1 in 18, and a median connect of about 12.7 s
 * against about 27 s (device probe, 3 runs). Why a relaunched Safari sometimes does not register is still
 * unknown, and each session still re-attaches. thumbjar does not clear Safari's site data: durable data
 * (cookies, localStorage, IndexedDB, cache) can now carry from one session to the next and across runs on a
 * reused simulator, and sessionStorage may carry over while Safari's tab survives.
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
    'appium:noReset': true,
    ...(simulator.wdaPath === undefined
      ? {}
      : {
          'appium:usePreinstalledWDA': true,
          'appium:prebuiltWDAPath': simulator.wdaPath,
        }),
  } as WebdriverIO.Capabilities
}

/** The simulator `env` names, as `thumbjar run` passes it to the stages that share its environment. */
export function simulatorOf(env: NodeJS.ProcessEnv): Simulator {
  return {
    udid: env.THUMBJAR_IOS_UDID,
    iosVersion: env.THUMBJAR_IOS_VERSION,
    wdaPath: env.THUMBJAR_IOS_WDA_PATH,
  }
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
