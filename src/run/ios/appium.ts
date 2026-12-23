// The Appium XCUITest server the iOS tests drive Safari through.
//
// `thumbjar run` uses one that is already listening on 4723, as a developer who keeps a server running has, and
// otherwise starts the one `thumbjar setup ios` installs under ~/.thumbjar/appium and stops it when the run ends. It
// never installs anything itself: a run that finds neither says so and fails its preparation, after the boot.

import {existsSync, readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {
  APPIUM_POLL_SECONDS,
  APPIUM_START_SECONDS,
  APPIUM_STATUS_SECONDS,
} from '../../device/budget.ts'
import {APPIUM_URL} from '../../ios/capabilities.ts'

export {APPIUM_URL}

/** Where `thumbjar setup ios` installs Appium and its XCUITest driver. */
export function appiumBinary(): string {
  return join(homedir(), '.thumbjar/appium/node_modules/.bin/appium')
}

/** The `APPIUM_HOME` `thumbjar setup ios` installs the XCUITest driver into, where that Appium finds it. */
export function appiumHome(): string {
  return join(homedir(), '.thumbjar/appium/home')
}

/** The version in a package's `package.json`, or `undefined` when the package is not installed there. */
export function installedVersion(directory: string): string | undefined {
  const file = join(directory, 'package.json')
  if (!existsSync(file)) {
    return undefined
  }
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as {version?: string})
      .version
  } catch {
    return undefined
  }
}

/**
 * How long Appium keeps a session alive with no command: longer than the whole test stage, so a file whose first
 * test spends minutes launching WebDriverAgent does not lose the session the later tests reuse.
 */
const KEEP_ALIVE_SECONDS = 1800

/** Whether a server already answers `/status`, so this run neither starts nor stops one. */
export async function appiumAnswers(signal?: AbortSignal): Promise<boolean> {
  return (await appiumStatus(signal, false)) !== undefined
}

/**
 * The server's answer to `/status`, its version among it when `read` and the body names one, or `undefined` when
 * nothing answers with 200.
 */
export async function appiumStatus(
  signal?: AbortSignal,
  read = true,
): Promise<{version?: string} | undefined> {
  const timeout = AbortSignal.timeout(APPIUM_STATUS_SECONDS * 1000)
  try {
    const response = await fetch(`${APPIUM_URL}/status`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok || !read) {
      // The body goes unread, so the connection closes instead of waiting on it.
      await response.body?.cancel()
      return response.ok ? {} : undefined
    }
    const version = statusVersion(await response.json().catch(() => undefined))
    return version === undefined ? {} : {version}
  } catch {
    return undefined
  }
}

/** The version a `/status` body names, `value.build.version` as Appium answers it. */
export function statusVersion(body: unknown): string | undefined {
  const version = (body as {value?: {build?: {version?: unknown}}} | null)
    ?.value?.build?.version
  return typeof version === 'string' && version !== '' ? version : undefined
}

/** The arguments `thumbjar run` starts Appium with, logging to `log`. */
export function appiumArgs(
  log: string,
  level: 'info' | 'debug' = 'info',
): string[] {
  return [
    '--keep-alive-timeout',
    String(KEEP_ALIVE_SECONDS),
    '--log',
    log,
    '--log-level',
    level,
  ]
}

/**
 * Waits for the server this run started to answer `/status`, for up to `APPIUM_START_SECONDS`, and answers whether
 * it did. `exited` says the server process is already gone, which ends the wait at once.
 */
export async function appiumReady(options: {
  signal: AbortSignal
  exited: () => boolean
  seconds?: number
}): Promise<boolean> {
  const deadline = Date.now() + (options.seconds ?? APPIUM_START_SECONDS) * 1000
  for (;;) {
    if (await appiumAnswers(options.signal)) {
      return true
    }
    if (options.exited() || Date.now() >= deadline) {
      return false
    }
    await delay(APPIUM_POLL_SECONDS * 1000, undefined, {
      signal: options.signal,
    })
  }
}
