import {describe, expect, test} from 'vitest'
import {
  LIVE_SAFARI_LIST,
  NO_SAFARI_LIST,
  TERMINATED_SAFARI_LIST,
} from './launchctl.test-support.ts'
import {hasProcessList, safariRunning} from './launchctl.ts'

const HEADER = 'PID\tStatus\tLabel\n'

describe(safariRunning.name, () => {
  test.each([
    ['a live Safari in the probe’s list', LIVE_SAFARI_LIST, true],
    ['the probe’s list with no Safari', NO_SAFARI_LIST, false],
    ['the probe’s list after the terminate', TERMINATED_SAFARI_LIST, false],
    [
      'a Safari with a PID and a non-zero status',
      `${HEADER}48146\t-9\tUIKitApplication:com.apple.mobilesafari[7c17][rb-legacy]\n`,
      true,
    ],
    [
      'a `-` PID',
      `${HEADER}-\t0\tUIKitApplication:com.apple.mobilesafari[7c17][rb-legacy]\n`,
      false,
    ],
    [
      'WebKit daemons',
      `${HEADER}-\t0\tcom.apple.webkit.webpushd\n812\t0\tcom.apple.webkit.networking\n`,
      false,
    ],
    [
      'another application’s label',
      `${HEADER}36624\t0\tUIKitApplication:com.apple.Preferences[6cd7][rb-legacy]\n`,
      false,
    ],
    [
      'a longer bundle identifier',
      `${HEADER}48146\t0\tUIKitApplication:com.apple.mobilesafari.extension[7c17]\n`,
      false,
    ],
    [
      'a label without its instance bracket',
      `${HEADER}48146\t0\tUIKitApplication:com.apple.mobilesafari\n`,
      false,
    ],
    [
      'a label with a prefix',
      `${HEADER}48146\t0\tcom.apple.UIKitApplication:com.apple.mobilesafari[7c17]\n`,
      false,
    ],
    [
      'a space instead of a tab',
      `${HEADER}48146 0 UIKitApplication:com.apple.mobilesafari[7c17]\n`,
      false,
    ],
    [
      'a PID that is not a number',
      `${HEADER}x48146\t0\tUIKitApplication:com.apple.mobilesafari[7c17]\n`,
      false,
    ],
    [
      'the row among Windows line endings',
      `${HEADER}48146\t0\tUIKitApplication:com.apple.mobilesafari[7c17][rb-legacy]\r\n`,
      true,
    ],
  ])('reads %s', (_, output, running) => {
    expect(safariRunning(output)).toBe(running)
  })
})

describe(hasProcessList.name, () => {
  test.each([
    ['the probe’s lists', NO_SAFARI_LIST, true],
    ['a header with no rows', HEADER, true],
    ['a header after a blank line', `\n${HEADER}`, true],
    ['nothing', '', false],
    ['rows with no header', '-\t0\tcom.apple.progressd\n', false],
    ['a header with other columns', 'PID Status Label\n', false],
  ])('recognises %s: %s', (_, output, recognised) => {
    expect(hasProcessList(output)).toBe(recognised)
  })
})
