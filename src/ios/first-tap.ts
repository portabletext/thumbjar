// Scratch first-tap mechanisms for the iOS ladder's rung 3, not for merge.
//
// Rung 3's run 1 proved the first web tap on the field is cancelled in about one cold session in three:
// backboardd skips the synthesized touch's own events ("didn't see a previous touch down or range-in
// event for pathIndex:2"), so the path is still "touching" when XCTest's virtual digitizer detaches and
// is cancelled, and the page sees `pointercancel` where it should see `focus`. The tap it measured is
// `element.click()` in the web context, which the XCUITest driver turns into one `POST /wda/tap` at the
// element's centre.
//
// This run asks whether another way of sending that same tap avoids the skip. `THUMBJAR_IOS_TAP` picks
// the way; unset is the run main makes, command for command. Nothing after the first tap changes.
//
// Run 3 read Safari's TipForMoreButton tip as the thing taking that tap: the tip is on screen before the
// first tap in every leg, and TipKit records it closed soon after the tap on every failing leg and much
// later on every passing one. Re-reading run 2's and run 3's logs for this run sharpens that: the close
// TipKit reasons `userClosed` is the driver's own `dismissTips` click 0.1 to 0.6 s earlier (20 of 20
// legs that reached it), and the close it reasons `displayCountExceeded` is the tip timing itself out
// (18 of 18 legs that did not). So the reason names who closed the tip, and the span before the close is
// mostly how long the leg took to get to the keyboard, not evidence about the tap.
//
// What survives that re-reading is the tip being up when the tap lands, in every leg of both runs, pass
// and fail alike. That makes it a candidate the data cannot rank, which is what this arm settles: take
// the tip away, send the same tap, and the failure rate answers.

import type {remote} from 'webdriverio'
import {COMMAND_KILL_SECONDS, SIMCTL_SECONDS} from '../device/budget.ts'
import {pyRepr, sleep} from '../device/util.ts'
import {execute} from '../process.ts'
import {SAFARI_TIP_BUTTON} from './tips.ts'

type Browser = Awaited<ReturnType<typeof remote>>

/** The environment variable that picks the arm. Unset leaves {@link sendFirstTap} on today's path. */
const TAP_ENV = 'THUMBJAR_IOS_TAP'

/**
 * The ways of sending the first tap this run compares.
 *
 * - `click`: today's `element.click()` on the page's field, in the web context.
 * - `native-tap`: `mobile: tap` in the native context, at the centre of the field's screen rect.
 * - `actions`: W3C pointer actions in the native context, at that same point, holding the touch down.
 * - `no-tip`: that same `actions` tap, after {@link takeTipAway} has taken Safari's tip off the screen.
 */
const FIRST_TAP_ARMS = ['click', 'native-tap', 'actions', 'no-tip'] as const

type FirstTapArm = (typeof FIRST_TAP_ARMS)[number]

/**
 * The arm this process was asked for, `click` when it was asked for none. A name that is no arm fails
 * here rather than measuring the default under another arm's name.
 */
export function firstTapArm(): FirstTapArm {
  const asked = process.env[TAP_ENV]
  if (asked === undefined || asked === '') {
    return 'click'
  }
  const arm = FIRST_TAP_ARMS.find((candidate) => candidate === asked)
  if (arm === undefined) {
    throw new Error(
      `${TAP_ENV} is ${pyRepr(asked)}, which is no way of sending the first tap: ${FIRST_TAP_ARMS.join(', ')}`,
    )
  }
  return arm
}

/**
 * How long the `actions` arm holds the touch down between `pointerDown` and `pointerUp`. A person's tap
 * is around this long, and run 1's cancels came apart between the touch landing and the digitizer
 * detaching, which is the span this hold widens.
 */
const HOLD_MS = 100

/**
 * Apple's own switch for a build that must show no tip, from WWDC23 session 10229 "Make features
 * discoverable with TipKit": the five testing options `Tips.configure` takes are each also a launch
 * argument, and `com.apple.TipKit.HideAllTips 1` is the one for "make sure that no tips show". A launch
 * argument prefixed with `-` is a value in the app's own defaults domain, so the same switch reaches an
 * app nobody launches by hand, which Safari here is: Appium launches it.
 *
 * Safari reads it when it starts, and Appium has already started Safari by the time this module runs, so
 * the key alone cannot be what this arm rests on. It is written anyway, before the tip is taken off the
 * screen below, because a leg whose tip never appears is the cleanest reading there is and because the
 * write costs one `simctl spawn`.
 */
const TIPS_OFF = [
  'com.apple.mobilesafari',
  'com.apple.TipKit.HideAllTips',
] as const

/**
 * Writes {@link TIPS_OFF} into the booted simulator's Safari defaults. `simctl spawn ... defaults write`
 * goes through the running preferences daemon, which is the write a booted device takes; a write straight
 * into the plist file would be flushed over by that daemon's own copy.
 *
 * Only logged: this arm does not rest on the key, and a `defaults` that failed must not stop the leg from
 * measuring what the dismiss below does.
 */
async function writeTipsOff(signal: AbortSignal): Promise<string> {
  const udid = process.env.THUMBJAR_IOS_UDID
  if (udid === undefined || udid === '') {
    return 'no THUMBJAR_IOS_UDID, so no defaults write'
  }
  const [domain, key] = TIPS_OFF
  const written = await execute(
    '/usr/bin/xcrun',
    [
      'simctl',
      'spawn',
      udid,
      'defaults',
      'write',
      domain,
      key,
      '-bool',
      'true',
    ],
    {seconds: SIMCTL_SECONDS, killAfter: COMMAND_KILL_SECONDS, signal},
  )
  return written.status === 0
    ? `wrote ${domain} ${key}`
    : `\`defaults write ${domain} ${key}\` exited with status ${written.status}${
        written.stderr.trim() ? `: ${written.stderr.trim()}` : ''
      }`
}

/** How long {@link takeTipAway} waits for the tip to leave the hierarchy, and how often it reads it. */
const TIP_GONE_MS = 10_000
const TIP_POLL_MS = 250

/**
 * What one leg's intervention did, which the trace records beside the tap so a leg's result is read
 * against the screen the tap went to rather than against what the arm meant to do.
 */
export type TipIntervention = {
  /** What the `defaults write` said. */
  defaults: string
  /** Whether Safari's tip was on screen when the arm looked. */
  tipSeen: boolean
  /** Whether the hierarchy no longer holds it, which for a leg that saw none is true from the start. */
  tipGone: boolean
  /** How long the dismiss and the reads after it took, in milliseconds. */
  ms: number
}

/**
 * Take Safari's tip off the screen before the first tap, and come back only once the native hierarchy no
 * longer holds it.
 *
 * The close button inside the TipView is what is clicked, not the popover's dismiss region: the region is
 * the thing under suspicion, and a tap on it is the very event this arm exists to keep away from the
 * field. `SAFARI_TIP_BUTTON` is the selector the driver's own `dismissTips` uses after the keyboard is up
 * (`./tips.ts`), so the tip is closed here the way it is closed there, only earlier.
 *
 * The wait is not a fix and not a retry: it is how the arm knows the screen the tap will land on. A tip
 * still in the hierarchy after {@link TIP_GONE_MS} is reported as such and the tap is sent anyway, so the
 * leg is still a reading rather than a leg lost to the intervention.
 */
export async function takeTipAway(options: {
  browser: Browser
  native: () => Promise<void>
  signal: AbortSignal
}): Promise<TipIntervention> {
  const {browser, native, signal} = options
  const defaults = await writeTipsOff(signal)
  const startedAt = Date.now()
  await native()
  const button = browser.$(SAFARI_TIP_BUTTON)
  const tipSeen = await button.isExisting()
  if (!tipSeen) {
    return {defaults, tipSeen, tipGone: true, ms: Date.now() - startedAt}
  }
  await button.click()
  const deadline = startedAt + TIP_GONE_MS
  let tipGone = false
  while (!tipGone && Date.now() < deadline) {
    tipGone = !(await browser.$(SAFARI_TIP_BUTTON).isExisting())
    if (!tipGone) {
      await sleep(TIP_POLL_MS / 1000)
    }
  }
  return {defaults, tipSeen, tipGone, ms: Date.now() - startedAt}
}

/** A rect on the screen, in points, as WebDriverAgent reports one. */
export type ScreenRect = {x: number; y: number; width: number; height: number}

/**
 * The screen rect of the element `selector` names, in points, as WebDriverAgent reports it: `getLocation`
 * and `getSize` are the two reads it answers a rect with.
 */
export async function screenRect(
  browser: Browser,
  selector: string,
): Promise<ScreenRect> {
  const element = browser.$(selector)
  const {x, y} = await element.getLocation()
  const {width, height} = await element.getSize()
  return {x, y, width, height}
}

/**
 * The point on the screen the native arms tap, the centre of `rect`. The trace converts this same point
 * into the page's own coordinates to ask what is there (`./diagnose.ts`), so it reads the point the arm
 * sends rather than one worked out again beside it.
 */
export function tapPoint(rect: ScreenRect): {x: number; y: number} {
  return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2}
}

/**
 * Send the first tap on the field the way `arm` says, leaving the session in the context that arm taps
 * from. The caller is in the web context, where the page handed `field` over.
 *
 * The native arms need the field as a point on the screen. `textView` is the fallback click's own
 * selector, the native text view of Safari's web view, which on this page is the field itself: the
 * fallback clicks it, and WebDriverAgent clicks an element at the centre of its rect. So the point below
 * is the point the fallback already lands on, and what these arms change is how the first tap sends it,
 * not where.
 *
 * `no-tip` sends what `actions` sends, item for item: the whole difference between the two arms is
 * {@link takeTipAway}, which the caller runs before this.
 */
export async function sendFirstTap(options: {
  arm: FirstTapArm
  browser: Browser
  field: WebdriverIO.Element
  native: () => Promise<void>
  textView: string
}): Promise<void> {
  const {arm, browser, field, native, textView} = options
  if (arm === 'click') {
    await browser.$(field).click()
    return
  }
  await native()
  const {x, y} = tapPoint(await screenRect(browser, textView))
  if (arm === 'native-tap') {
    await browser.execute('mobile: tap', {x, y})
    return
  }
  // WebDriverAgent synthesizes W3C actions for touch alone, and the XCUITest driver rewrites the pointer
  // type to `touch` anyway, so it is set here to say what is being sent. `perform(true)` skips the
  // `releaseActions` that would follow, which the driver answers in a native context without sending
  // anything to WebDriverAgent: this arm is the four items below and nothing else.
  await browser
    .action('pointer', {parameters: {pointerType: 'touch'}})
    .move({x, y, duration: 0, origin: 'viewport'})
    .down()
    .pause(HOLD_MS)
    .up()
    .perform(true)
}
