import {readdirSync} from 'node:fs'
import {expect, test} from 'vitest'
import {driverRuns} from '../../driver.ts'
import {jar} from '../../vitest/jar.ts'
import {suiteSession} from './session.ts'

// What a case the keyboard cannot drive leaves behind: the test ends skipped with the keyboard's note,
// and nothing else happened. The driver recorded no call, so no test was charged for device work, and the
// out directory holds no artifact of a call that never touched the device. `before` is read when the file
// loads, so a file the preparation wrote into is not counted as this test's doing.
const before = new Set(readdirSync(suiteSession().out))

test('Scenario: A case the keyboard cannot drive skips the test', async (context) => {
  await jar(context).thumb.keys('kyou').pick('今日').run()
})

test('Scenario: The skipped case recorded no call and wrote no artifact', () => {
  expect({
    runs: driverRuns,
    written: readdirSync(suiteSession().out).filter(
      (name) => !before.has(name),
    ),
  }).toEqual({runs: [], written: []})
})
