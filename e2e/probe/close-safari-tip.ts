// Scratch diagnosis probe for thumbjar#78: not for merge. Ported from probe/ios-reliability (5a910b9).
//
// Opens one Appium Safari session before the test run, with exactly the session options `runOnSimulator` in
// src/ios/typing.ts uses, so the first session a test opens is a warm one: the cold WebDriverAgent build
// happens here, and Safari's first-launch TipKit tip is closed here. Run 47890560436 showed the tip appears
// once per simulator and that closing it persists, so the test's own session sees no tip.
//
// Writes out/close-tip.json: tipSeen, msToAppear, postSessionMs (client wall time around POST /session,
// the cold WebDriverAgent build included), dismissed and any error.

import {mkdirSync, writeFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {remote} from 'webdriverio'
import {pagePort, pageUrl, openedPageUrl} from '../../src/device/page-url.ts'
import {SESSION_START_MS} from '../../src/ios/budget.ts'
import {
  keyboardSettings,
  safariCapabilities,
} from '../../src/ios/capabilities.ts'

/** How long after the page's load event the setup watches for the tip, and its minimum observation window. */
const OBSERVE_MS = 20_000

/** How often it reads the native source while it watches. */
const POLL_MS = 500

/** How many reads confirm one dismiss tap closed the tip. */
const DISMISS_READS = 10

mkdirSync('out', {recursive: true})
const result: {
  tipSeen: boolean
  msToAppear: number | null
  postSessionMs: number | null
  dismissed: boolean
  error?: string
} = {
  tipSeen: false,
  msToAppear: null,
  postSessionMs: null,
  dismissed: false,
}
let browser: Awaited<ReturnType<typeof remote>> | undefined
try {
  // Client wall time for the single POST /session, including the cold WebDriverAgent build.
  const sessionStartedAt = Date.now()
  try {
    browser = await remote({
      hostname: '127.0.0.1',
      port: 4723,
      logLevel: 'warn',
      connectionRetryTimeout: SESSION_START_MS,
      connectionRetryCount: 0,
      capabilities: safariCapabilities(),
    })
  } finally {
    result.postSessionMs = Date.now() - sessionStartedAt
  }
  await browser.updateSettings(keyboardSettings)
  // The same web context switch the driver makes before it opens the page.
  const contexts = (await browser.getContexts()) as Array<string | {id: string}>
  const ids = contexts.map((entry) =>
    typeof entry === 'string' ? entry : entry.id,
  )
  await browser.switchContext(ids.find((id) => id.startsWith('WEBVIEW')) ?? '')
  await browser.url(openedPageUrl(pageUrl('page/editor.html', pagePort())))
  const loadedAt = Date.now()
  const deadline = loadedAt + OBSERVE_MS
  await browser.switchContext('NATIVE_APP')
  const tipSelector = '//XCUIElementTypeOther[@name="TipView"]'
  while (Date.now() < deadline) {
    const tip = browser.$(tipSelector)
    if (await tip.isDisplayed()) {
      result.tipSeen = true
      result.msToAppear = Date.now() - loadedAt
      writeFileSync('out/setup-tip-before.xml', await browser.getPageSource())
      await tip.$('.//XCUIElementTypeButton[@name="xmark.circle.fill"]').click()
      for (let read = 0; read < DISMISS_READS; read++) {
        if (!(await browser.$(tipSelector).isDisplayed())) {
          result.dismissed = true
          break
        }
        if (read < DISMISS_READS - 1) {
          await sleep(POLL_MS)
        }
      }
      if (!result.dismissed) {
        throw new Error(
          `TipView stayed displayed after one dismiss tap and ${DISMISS_READS} reads`,
        )
      }
      break
    }
    await sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())))
  }
  // The same minimum observation window whether or not a tip showed, so both arms wait alike.
  await sleep(Math.max(0, deadline - Date.now()))
  writeFileSync('out/setup-tip-after.xml', await browser.getPageSource())
} catch (error) {
  result.error = String(error)
  process.exitCode = 1
} finally {
  try {
    await browser?.deleteSession()
  } catch (error) {
    result.error =
      `${result.error ?? ''}\nSession cleanup failed: ${String(error)}`.trim()
    process.exitCode = 1
  }
  writeFileSync('out/close-tip.json', JSON.stringify(result, null, 2))
}
