// Time bounds of one iOS session, in milliseconds except where a name says seconds. The driver makes one
// attempt and Appium holds the simulator while it works, so the client's bound on a session has to cover
// everything Appium is allowed to spend on it, and the test timeout has to cover that in turn.

/**
 * How long Appium may spend bringing WebDriverAgent up, the `appium:wdaLaunchTimeout` capability. The first
 * session on a machine builds and installs WebDriverAgent with Xcode before the simulator can run it, which
 * on a cold GitHub macOS runner took over seven minutes.
 */
export const WDA_LAUNCH_MS = 900_000

/**
 * What `POST /session` does around that launch: Appium sets the simulator up and restarts Safari before it,
 * then attaches to the web view and opens the first URL after it. On a cold runner the part before the
 * launch alone took over three minutes.
 */
const SESSION_SETUP_MS = 300_000

/**
 * How long the client waits for `POST /session`, the `connectionRetryTimeout` option. Appium answers only
 * once the session is ready, so this covers the launch and the setup around it: a client that gave up while
 * Appium was still working would leave that session holding the simulator, and the next one fails with
 * "WebDriverAgent is not initialized".
 *
 * The option also bounds each later command, so it is a ceiling on one hung command, not a budget the test
 * timeout below covers.
 */
export const SESSION_START_MS = WDA_LAUNCH_MS + SESSION_SETUP_MS

/**
 * How long the key map walk waits for the field on its own page before it taps into it. The XCUITest driver
 * navigates under a 6-second deadline of its own and returns the navigation at that deadline whether or not
 * the page loaded, so a walk that took the return as the page being there tapped into an empty screen. The
 * page is served from `127.0.0.1` and loads in a second or two on a working simulator, so this is headroom
 * for a loaded machine rather than a time a load is expected to take.
 */
export const PAGE_LOAD_MS = 60_000

/**
 * The test's own work once the session is open: Safari loads the page, the field takes focus, the keyboard
 * comes up and switches language, and each step taps its keys and reads the page back.
 */
const TEST_WORK_MS = 300_000

/**
 * The iOS test timeout: the longest session start, which the test spends before its first tap, and an
 * allowance for the test's own work on top of it. It is headroom for a slow start, not a worst case: below the
 * session start it would stop a test while WebDriverAgent was still launching for it.
 */
export const IOS_TEST_TIMEOUT_SECONDS = (SESSION_START_MS + TEST_WORK_MS) / 1000
