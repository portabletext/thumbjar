/** The one orientation WebDriver reports that thumbjar types in. WebdriverIO passes the value through as sent. */
const PORTRAIT = 'PORTRAIT'

/**
 * Refuses a session whose simulator is not in portrait. The key map holds portrait coordinates, so a rotated
 * simulator would tap where no key is. The orientation is read once, through the session, before any other
 * command; a read that fails is refused too, since the keys' place is then unknown.
 */
export async function requirePortrait(
  browser: {getOrientation(): Promise<string>},
  udid: string | undefined,
): Promise<void> {
  const simulator = `iOS simulator ${udid ?? '(unnamed)'}`
  let orientation: unknown
  try {
    orientation = await browser.getOrientation()
  } catch (error) {
    throw refusal(
      simulator,
      error instanceof Error ? error.message : error,
      error,
    )
  }
  if (typeof orientation !== 'string') {
    throw refusal(simulator, `it answered ${String(orientation)}`)
  }
  if (orientation !== PORTRAIT) {
    throw new Error(
      `The ${simulator} is in ${orientation.toLowerCase()}, and thumbjar only types in portrait. Rotate it to portrait (Device › Rotate Left in Simulator, or Rotate Right) and run again.`,
    )
  }
}

function refusal(simulator: string, cause: unknown, error?: unknown): Error {
  return new Error(
    `thumbjar could not read the orientation of the ${simulator} (${String(cause)}), so it does not know where the keys are. It refuses rather than guessing: check that the simulator is booted and in portrait, then run again.`,
    error === undefined ? undefined : {cause: error},
  )
}
