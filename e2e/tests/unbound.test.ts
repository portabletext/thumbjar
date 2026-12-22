import {randomUUID} from 'node:crypto'
import {expect, test, vi} from 'vitest'
import {adb} from '../../src/device/adb.ts'
import {cdpEval} from '../../src/device/cdp.ts'
import {purposePageUrl} from '../../src/device/page-url.ts'
import {Device} from '../../src/device/u2.ts'
import {runAbortable, runOnSerial} from '../../src/device/util.ts'
import * as field from '../../src/gboard/field.ts'
import {selectGboard} from '../../src/gboard/scratch-keyboard.ts'
import {closeChrome, openKeyboard} from '../../src/gboard/typing.ts'
import {readSession, type Session} from '../../src/session.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
const recoveries = ['retap', 'ime-set', 'blur'] as const
const cases = recoveries.flatMap((recovery, index) => {
  const trial = index + 1
  const pair = (stop: boolean) =>
    [true, false].map((focus) => ({trial, stop, focus, blur: false, recovery}))
  return [
    ...pair(true),
    ...pair(false),
    {trial, stop: true, focus: true, blur: true, recovery},
  ]
})

test.for(cases)(
  'unbound $trial stop=$stop focus=$focus blur=$blur retry=$recovery',
  async (arm, context) => {
    const session = readSession(process.env.THUMBJAR_SESSION!)!
    await runOnSerial(session.serial, () =>
      runAbortable(context.signal, () => probe(session, arm)),
    )
  },
)

async function probe(session: Session, arm: (typeof cases)[number]) {
  const {pageUrl, out} = session
  const purpose = `unbound-${arm.focus ? 'focus' : 'plain'}-${randomUUID()}`
  const url = purposePageUrl(pageUrl, purpose)
  const devices: Device[] = []
  let ready = false
  let taps = 0
  const evaluate = field.evalOnField
  vi.spyOn(field, 'evalOnField').mockImplementation(async (expression, retry) => {
    const result = await evaluate(expression, retry)
    if (expression === field.FIELD_RECT) ready = true
    return result
  })
  async function connect() {
    const device = await Device.connect()
    devices.push(device)
    const click = device.click.bind(device)
    vi.spyOn(device, 'click').mockImplementation(async (tapX, tapY) => {
      if (!ready) return click(tapX, tapY)
      taps++
      if (taps > 2) throw new Error('Gboard still hidden after recovery')
      if (taps === 2 && arm.recovery === 'ime-set') {
        await adb([
          'shell', 'ime', 'set', `${GBOARD}/com.android.inputmethod.latin.LatinIME`,
        ])
      }
      if (taps === 1 ? arm.blur : arm.recovery === 'blur') {
        await cdpEval('document.getElementById("ed").blur()')
      }
      await click(tapX, tapY)
    })
    return device
  }
  try {
    if (arm.stop) await adb(['shell', 'am', 'force-stop', GBOARD])
    await selectGboard()
    await openKeyboard(purpose, {url, out}, connect, {})
    expect(taps, 'Gboard should appear after the first field tap').toBe(1)
  } finally {
    vi.restoreAllMocks()
    await closeChrome()
    for (const device of devices) await device.close()
  }
}
