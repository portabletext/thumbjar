import {expect, test} from 'vitest'
import {WDA_LAUNCH_MS} from './budget.ts'
import {safariCapabilities} from './capabilities.ts'

test('only a prepared runner changes the Safari session', () => {
  const simulator = {udid: 'SIM', iosVersion: '17.0'}
  const original = {
    'platformName': 'iOS',
    'browserName': 'Safari',
    'appium:automationName': 'XCUITest',
    'appium:udid': 'SIM',
    'appium:platformVersion': '17.0',
    'appium:nativeWebTap': true,
    'appium:connectHardwareKeyboard': false,
    'appium:wdaLaunchTimeout': WDA_LAUNCH_MS,
    'appium:newCommandTimeout': 300,
    'appium:webviewConnectTimeout': 30_000,
    'appium:noReset': true,
  }
  expect(safariCapabilities(simulator)).toStrictEqual(original)
  const prepared = {...simulator, wdaPath: '/runner.app'}
  expect(safariCapabilities(prepared)).toStrictEqual({
    ...original,
    'appium:usePreinstalledWDA': true,
    'appium:prebuiltWDAPath': '/runner.app',
  })
})
