import {describe, expect, test} from 'vitest'
import {retryAfter} from './retry.ts'

describe(retryAfter.name, () => {
  test('retries a run whose simulator never booted, which left no timing at all', () => {
    expect(retryAfter('')).toEqual({
      retry: true,
      line: 'BOOT_RETRY: the simulator never booted, retrying once on a freshly booted simulator',
    })
  })

  test('retries a run whose boot ran out of time before bootstatus returned', () => {
    expect(
      retryAfter(
        'PREP FAILED: the simulator 1F0 had not finished booting after 900s: `simctl bootstatus -b` never returned\nCHECKED skipped at 940\n',
      ),
    ).toEqual({
      retry: true,
      line: 'BOOT_RETRY: the simulator never booted, retrying once on a freshly booted simulator',
    })
  })

  test('retries a run whose simulator simctl no longer lists as booted', () => {
    expect(
      retryAfter('BOOTED at 160\nPREP FAILED: Appium\nCHECKED lost at 400\n'),
    ).toEqual({
      retry: true,
      line: 'DEVICE_LOST_RETRY: simctl lost the simulator after boot, retrying once on a freshly booted simulator',
    })
  })

  test('retries a test stage where no test opened a session on a simulator the check found reachable', () => {
    expect(
      retryAfter(
        'BOOTED at 160\nCHECKED device at 900\nPREP NO_SESSION\nDONE at 960\n',
      ),
    ).toEqual({
      retry: true,
      line: 'NO_SESSION_RETRY: no Safari session opened on the simulator, retrying once on a freshly booted simulator',
    })
  })

  test('never retries a test failure on a reachable simulator', () => {
    expect(
      retryAfter('BOOTED at 160\nCHECKED device at 900\nDONE at 960\n'),
    ).toEqual({retry: false})
  })

  test('never retries a run that needed no device check', () => {
    expect(
      retryAfter('BOOTED at 160\nCHECKED skipped at 900\nDONE at 960\n'),
    ).toEqual({retry: false})
  })

  test('never retries a prep failure on a reachable simulator, such as a missing Appium', () => {
    expect(
      retryAfter(
        'BOOTED at 160\nPREP FAILED: nothing answers http://127.0.0.1:4723/status and there is no Appium\nCHECKED device at 400\n',
      ),
    ).toEqual({retry: false})
  })

  test('never retries a booted run that ended before the device check reached a verdict', () => {
    expect(retryAfter('BOOTED at 160\nPREP FAILED: Appium\n')).toEqual({
      retry: false,
    })
  })

  test('retries as a lost simulator a run with no session after which the check lost the device', () => {
    expect(
      retryAfter('BOOTED at 160\nPREP NO_SESSION\nCHECKED lost at 600\n'),
    ).toEqual({
      retry: true,
      line: 'DEVICE_LOST_RETRY: simctl lost the simulator after boot, retrying once on a freshly booted simulator',
    })
  })

  test('never retries a retry, whatever it ended with', () => {
    expect([
      retryAfter('RETRY\n'),
      retryAfter('BOOTED at 160\nCHECKED lost at 400\nRETRY\n'),
      retryAfter(
        'RETRY\nBOOTED at 900\nCHECKED device at 1300\nPREP NO_SESSION\n',
      ),
    ]).toEqual([{retry: false}, {retry: false}, {retry: false}])
  })
})
