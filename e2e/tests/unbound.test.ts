import {randomUUID} from 'node:crypto'
import {appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {beforeAll, expect, test, vi} from 'vitest'
import * as android from '../../src/device/adb.ts'
import {cdpEval} from '../../src/device/cdp.ts'
import {purposePageUrl} from '../../src/device/page-url.ts'
import {Device} from '../../src/device/u2.ts'
import {runAbortable, runOnSerial} from '../../src/device/util.ts'
import * as field from '../../src/gboard/field.ts'
import {selectGboard} from '../../src/gboard/scratch-keyboard.ts'
import {closeChrome, openKeyboard} from '../../src/gboard/typing.ts'
import {readSession} from '../../src/session.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
const {adb} = android
const session = readSession(process.env.THUMBJAR_SESSION!)!
let versions: Record<string, string>

beforeAll(async () => {
  await runOnSerial(session.serial, async () => {
    const version = async (name: string) =>
      (await adb(['shell', 'dumpsys', 'package', name])).match(
        /versionName=(\S+)/,
      )?.[1] ?? 'unknown'
    versions = {
      api: (await adb(['shell', 'getprop', 'ro.build.version.sdk'])).trim(),
      gboard: await version(GBOARD),
      chrome: await version('com.android.chrome'),
      keyboard: session.keyboard,
    }
    console.log('UNBOUND', JSON.stringify(versions))
  })
})

function lines(dump: string, pattern: RegExp) {
  return dump
    .split(/\r?\n/)
    .filter((line) => pattern.test(line))
    .map((line) => line.trim())
}

async function caseLog(marker: string) {
  const log = await adb(['logcat', '-d', '-v', 'epoch'])
  const start = log.indexOf(marker)
  if (start < 0) return {error: 'missing case marker', lines: []}
  return {lines: lines(log.slice(start), /ImeTracker|onStartInput/i)}
}

const recoveries = ['retap', 'ime-set', 'blur'] as const
const cases = recoveries.flatMap((recovery, index) => {
  const trial = index + 1
  const pair = (stop: boolean) =>
    (index % 2 ? [false, true] : [true, false]).map((focus) => ({
      trial,
      stop,
      focus,
      blur: false,
      recovery,
    }))
  return [
    ...pair(true),
    ...pair(false),
    {trial, stop: true, focus: true, blur: true, recovery},
  ]
})

test.for(cases)(
  'unbound $trial stop=$stop focus=$focus blur=$blur retry=$recovery',
  async (arm, context) => {
    await runOnSerial(session.serial, () =>
      runAbortable(context.signal, () => probe(arm)),
    )
  },
)

async function probe(arm: (typeof cases)[number]) {
  const {pageUrl, out} = session
  const purpose = `unbound-${arm.focus ? 'focus' : 'plain'}-${randomUUID()}`
  const marker = `begin-${purpose}`
  const url = purposePageUrl(pageUrl, purpose)
  const devices: Device[] = []
  const started = Date.now()
  const elapsed = () => Date.now() - started
  const timeline: Record<string, unknown>[] = []
  const record = (stage: string, details = {}) =>
    timeline.push({stage, ms: elapsed(), ...details})
  let ready = false
  let target: {tapX: number; tapY: number} | undefined
  const outcomes: Record<string, unknown>[] = []
  let taps = 0
  let polls = 0
  let shown = false
  let failure: string | undefined
  let lastBinding: string[] = []
  const page = () =>
    cdpEval('window.unbound()', false).catch((error) => ({
      error: String(error),
    }))
  async function snapshot(
    stage: string,
    input = adb(['shell', 'dumpsys', 'input_method']),
  ) {
    const ms = elapsed()
    const [ime, windows, editor] = await Promise.all([
      input,
      adb(['shell', 'dumpsys', 'window']).catch(String),
      ready ? page() : undefined,
    ])
    lastBinding = lines(
      ime,
      /mCurMethod=|mBoundToMethod=|mCurId=|mSelectedMethodId=|mHaveConnection=|mHasMainConnection=|mVisibleBound=|mEnabledSession=|mCurToken=|mCurClient=|mCurFocusedWindow|mServedView=|mInputShown=|mIsInputViewShown=|mShowRequested=|mInputStarted=/,
    )
    timeline.push({
      stage,
      ms,
      endMs: elapsed(),
      taps,
      polls,
      binding: lastBinding,
      windows: lines(
        windows,
        /mCurrentFocus|mFocusedApp|mInputMethodWindow|mIme(Input|Layering|Control)Target|mInputMethodTarget|mImeShowing|Error/,
      ),
      editor,
    })
    return ime
  }
  vi.spyOn(android, 'adb').mockImplementation(async (args, timeout) => {
    const result = adb(args, timeout)
    if (!taps || shown || args.join(' ') !== 'shell dumpsys input_method')
      return result
    polls++
    const dump = await snapshot('poll', result)
    shown = /mInputShown=true|mIsInputViewShown=true/.test(dump)
    if (shown || polls % 6 === 0) {
      outcomes.push({
        tap: taps,
        action: taps === 1 ? 'initial' : arm.recovery,
        ms: elapsed(),
        shown,
        binding: lastBinding.filter((line) =>
          /mCurMethod=|mBoundToMethod=/.test(line),
        ),
      })
    }
    return dump
  })
  const evaluate = field.evalOnField
  vi.spyOn(field, 'evalOnField').mockImplementation(
    async (expression, retry) => {
      const result = await evaluate(expression, retry)
      if (expression === field.FIELD_RECT) {
        ready = true
        record('field', {rect: result})
      }
      return result
    },
  )
  async function connect() {
    const device = await Device.connect()
    devices.push(device)
    const click = device.click.bind(device)
    vi.spyOn(device, 'click').mockImplementation(async (tapX, tapY) => {
      if (!ready || shown) return click(tapX, tapY)
      target ??= {tapX, tapY}
      if (tapX !== target.tapX || tapY !== target.tapY) return click(tapX, tapY)
      if (taps === 2) throw new Error('Gboard still hidden after recovery')
      if (taps === 1) expect(polls).toBe(6)
      taps++
      await snapshot('before-tap')
      if (taps === 2 && arm.recovery === 'ime-set') {
        record('ime-set')
        await adb([
          'shell',
          'ime',
          'set',
          `${GBOARD}/com.android.inputmethod.latin.LatinIME`,
        ])
      }
      if (taps === 1 ? arm.blur : arm.recovery === 'blur') {
        record('blur')
        await cdpEval('document.getElementById("ed").blur()')
      }
      record('tap', {taps, tapX, tapY, editor: await page()})
      await click(tapX, tapY)
      record('after-tap', {editor: await page()})
    })
    return device
  }
  try {
    await adb(['shell', 'log', '-t', 'thumbjar', marker])
    await snapshot('baseline')
    if (arm.stop) {
      record('force-stop')
      await adb(['shell', 'am', 'force-stop', GBOARD])
    }
    await snapshot('before-select')
    record('select')
    await selectGboard()
    await snapshot('after-select')
    await openKeyboard(purpose, {url, out}, connect, {})
    expect(shown, 'observed a visible IME in the driver polls').toBe(true)
    expect(taps, 'Gboard should appear after the first field tap').toBe(1)
  } catch (error) {
    failure = String(error)
    throw error
  } finally {
    vi.restoreAllMocks()
    try {
      const logcat = await caseLog(marker).catch((error) => ({
        error: String(error),
        lines: [],
      }))
      const summary = {
        purpose,
        arm,
        started,
        ms: elapsed(),
        taps,
        polls,
        shown,
        failure,
        target,
        outcomes,
        logError: 'error' in logcat ? logcat.error : undefined,
        tracker: logcat.lines.filter((line) => /ImeTracker/i.test(line)).length,
        starts: logcat.lines.filter((line) =>
          /onStartInput(?!View)/i.test(line),
        ).length,
        views: logcat.lines.filter((line) => /onStartInputView/i.test(line))
          .length,
      }
      appendFileSync(
        join(out, 'unbound.jsonl'),
        `${JSON.stringify({...summary, versions, timeline, logcat})}\n`,
      )
      console.log('UNBOUND', JSON.stringify(summary))
    } finally {
      await Promise.all([
        closeChrome(),
        ...devices.map((device) => device.close()),
      ])
    }
  }
}
