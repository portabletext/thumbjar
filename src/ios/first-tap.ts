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

import type {remote} from 'webdriverio'
import {pyRepr} from '../device/util.ts'

type Browser = Awaited<ReturnType<typeof remote>>

/** The environment variable that picks the arm. Unset leaves {@link sendFirstTap} on today's path. */
const TAP_ENV = 'THUMBJAR_IOS_TAP'

/**
 * The ways of sending the first tap this run compares.
 *
 * - `click`: today's `element.click()` on the page's field, in the web context.
 * - `native-tap`: `mobile: tap` in the native context, at the centre of the field's screen rect.
 * - `actions`: W3C pointer actions in the native context, at that same point, holding the touch down.
 */
const FIRST_TAP_ARMS = ['click', 'native-tap', 'actions'] as const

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
