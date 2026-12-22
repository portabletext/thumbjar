// One attempt on the device: open the page in Chrome, raise Gboard, drive each step on its keys, and read
// the page's text, selection and events back over CDP.

import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import type {Bridge} from '../bridge.ts'
import type {CaretRead, GlyphRead, PageRead, Touches} from '../caret-page.ts'
import {
  androidFrame,
  CARET_KEY,
  READ_CARET,
  readTargetExpression,
  tapCaret,
  tapPage,
  LONG_PRESS_MS,
  PAGE_ARRIVAL,
  SETTLE,
  TOUCH_ENDS,
  TOUCHES,
  touchGlyph,
  type CaretBackend,
  type GlyphBackend,
} from '../caret.ts'
import {androidCoverage} from '../coverage.ts'
import {
  adb,
  adbExit,
  adbLostDevice,
  ProcessNotStoppedError,
  shellQuote,
  thrownValue,
  throwIfStrictLoss,
  unstoppedProcesses,
  type AdbLoss,
} from '../device/adb.ts'
import {
  CHROME_ADB_SECONDS,
  CHROME_PID_SECONDS,
  DEVICE_STATE_SECONDS,
} from '../device/budget.ts'
import {
  cdpEval,
  CDP_PORT,
  PageExceptionError,
  setCurrentUrl,
  targets,
} from '../device/cdp.ts'
import {localhostPort, openedPageUrl} from '../device/page-url.ts'
import {RPCError, type Device} from '../device/u2.ts'
import {
  currentInspection,
  currentSignal,
  describeError,
  guardedErrorMessage,
  guardedErrorRepr,
  isInstance,
  phase,
  pyLen,
  pyRepr,
  pySorted,
  pyStr,
  sleep,
  throwIfAborted,
  UNPRINTABLE_ERROR,
  writeArtifact,
} from '../device/util.ts'
import {graphemeSelection} from '../graphemes.ts'
import type {KeyMap} from '../key-map.ts'
import {composes, regionalKeyboard} from '../keyboard.ts'
import type {
  Commit,
  GraphemeSelection,
  Json,
  PageEvent,
  ResolvedRunOptions,
  Run,
  Step,
  StepRecord,
} from '../steps.ts'
import {Timeline} from '../timeline.ts'
import {
  FIELD_FOCUSED,
  FIELD_RECT,
  FOCUS_FIELD,
  NOT_CONNECTED,
  PAGE_STATE,
  evalOnField,
  fieldPoint,
  type FieldRect,
  pageAction,
} from './field.ts'
import {nodeKeys, packageNodes, type PackageNode} from './hierarchy.ts'
import {
  prepareMappedText,
  refreshKeyMap,
  restoreLetterPage,
  typeMappedText,
} from './key-map.ts'
import {
  describeSubtype,
  GBOARD,
  matchesKeyboard,
  selectedGboardSubtype,
} from './subtype.ts'
import {LETTERS} from './support.ts'

export {adbLostDevice, type AdbLoss} from '../device/adb.ts'

const CHROME = 'com.android.chrome'

type Keys = Map<string, [number, number]>
type PageState = {
  state?: Json
  text: string | null
  events: PageEvent[]
  [key: string]: unknown
}

/** A classified digit long press eligible for one retry. */
export class MistapError extends Error {}

export class ConversionRowGoneError extends Error {
  override name = 'ConversionRowGoneError'
}

export class CompositionSplitError extends Error {
  override name = 'CompositionSplitError'
  readonly events: PageEvent[]

  constructor(message: string, events: PageEvent[]) {
    super(message)
    this.events = events
  }
}

/** The keys the driver tapped in one step and the events the page recorded during it. */
export type StepTaps = {keys: string[]; events: PageEvent[]}

/**
 * What one `jar(context).run()` attempt shares with the call around it.
 */
export type AttemptHooks = {
  /** Set while an attempt runs, and called once with the attempt's error before its failure is recovered or its screen dumped. */
  beforeRecovery?: (error: unknown) => void
  /**
   * Set immediately before the attempt's first tap on a key that types is issued, a letter, a symbol, a
   * candidate, Space, Enter or Delete, so a tap whose reply failed or never came counts as sent. The taps
   * that focus the field, switch Gboard's layout or tap Shift type nothing and leave it unset.
   */
  inputSent: boolean
  /** The pids of the Chrome the restart before this attempt stopped, so the attempt types only in a new one. */
  previousChrome?: string[]
  /**
   * Read the page into the record of the step that failed, set once the attempt's page loaded. The call
   * runs it after the attempt's deadline settled, under a bound of its own.
   */
  readAfterFault?: () => Promise<void>
}

/**
 * Open the page in Chrome, drive `steps` on Gboard and read back a record of each. A step that throws is
 * recorded as `failed`, the steps after it as `skipped`, and the attempt throws its error as a driver
 * fault, after passing it with the records to `onStepFailure` and writing the records to `<name>.json`.
 * A candidate Gboard does not offer fails its step. With `hooks`, the attempt marks its input sent, checks
 * Chrome is new after a restart, and leaves the read of the page after a failed step to `hooks`, which
 * writes the records again once it filled them.
 */
export async function runInChrome(
  name: string,
  {url: pageUrl, keyboard, layout, steps, out}: ResolvedRunOptions,
  connect: () => Promise<Device>,
  onStepFailure?: (error: unknown, records: StepRecord[]) => void,
  hooks?: AttemptHooks,
  onTaps?: (taps: StepTaps[]) => void,
  keyMap?: KeyMap,
  recordTimeline = true,
): Promise<Run> {
  const result: Record<string, unknown> = {url: pageUrl, steps}
  const records: StepRecord[] = []
  const writeRecords = () => {
    result.records = records
    // Serializing runs the steps' getters and `toJSON`, so a failure to write the artifact never replaces
    // the step's error or decides whether it is retried.
    try {
      writeArtifact(`${out}/${name}.json`, JSON.stringify(result, null, 2))
    } catch (artifactError) {
      phase(`failure artifact not written: ${describeError(artifactError)}`)
    }
  }
  let run: Run
  let timeline: Timeline | undefined
  let initialText: string | null = null
  try {
    const texts = keyMap
      ? steps.flatMap((step) => (step.type === 'type' ? [step.text] : []))
      : []
    if (keyMap && texts.length) {
      refreshKeyMap(keyMap, out)
    }
    let recording = false
    const device = await openKeyboard(
      name,
      {url: pageUrl, keyboard, out, ...(layout === undefined ? {} : {layout})},
      connect,
      result,
      hooks?.previousChrome,
      true,
      recordTimeline
        ? () => {
            recording = true
          }
        : undefined,
    )
    if (keyMap && texts.length) {
      try {
        await prepareMappedText(device, keyMap, texts, out)
      } catch (error) {
        records.push(
          ...failedStepRecords(
            steps,
            0,
            guardedErrorRepr(thrownValue(error)),
            [],
          ),
        )
        throw error
      }
    }
    if (recording) {
      timeline = new Timeline(out, name, steps.length, (expression) =>
        cdpEval(expression, false),
      )
    }
    const outcome = await runSteps(device, name, result, steps, {
      timeline,
      records,
      keyboard,
      out,
      hooks,
      onTaps,
      keyMap,
    })
    initialText = outcome.initialText
    run = {
      steps: records,
      text: outcome.text,
      selection: outcome.selection,
      events: outcome.events,
      ...(Object.hasOwn(outcome, 'state') ? {state: outcome.state} : {}),
    }
  } catch (error) {
    if (records.length > 0) {
      onStepFailure?.(error, records)
    }
    if (timeline) {
      hooks?.beforeRecovery?.(error)
      await timeline.checkpoint('failed')
    }
    if (records.length > 0) {
      writeRecords()
      const failed = records.find((record) => record.status === 'failed')
      if (hooks !== undefined && failed !== undefined) {
        hooks.readAfterFault = async () => {
          // Read once: the failed step already waited for a page that is not connected, which has none.
          const boundary = await readBoundary(false)
          if (boundary === null) {
            phase('page after the fault: not connected')
            return
          }
          const {state, selection, focused} = boundary
          if (state.state !== undefined) {
            failed.stateAfter = state.state
          }
          failed.textAfter = state.text
          failed.selectionAfter = selection
          failed.focusedAfter = focused
          phase(
            `page after the fault: text ${pyRepr(state.text)}, focused ${pyRepr(focused)}`,
          )
          writeRecords()
        }
      }
    }
    throw error
  }
  result.run = run
  writeArtifact(`${out}/${name}.json`, JSON.stringify(result, null, 2))
  phase(
    `ran ${pyRepr(run.text)} steps=${records.map((record) => `${record.type}:${record.status}`).join('/')}`,
  )
  if (
    !steps.some(
      (step) =>
        step.type === 'page' ||
        step.type === 'tapPage' ||
        (keyMap && step.type === 'type'),
    )
  ) {
    throwOnUnexpectedDigit(
      run.text,
      (initialText ?? '') +
        steps
          .map((step) =>
            step.type === 'compose'
              ? step.letters
              : step.type === 'type'
                ? step.text
                : '',
          )
          .join(''),
    )
  }
  return run
}

/**
 * A new error whose message is `error`'s, or `error` as a string when it is not an `Error`, followed by
 * one line per step of `records`, with `error` as its `cause`. When reading or converting that message
 * throws, the message starts with `UNPRINTABLE_ERROR` instead.
 */
export function withStepRecords(error: unknown, records: StepRecord[]): Error {
  const lines = records.map(
    (record, index) =>
      `  ${index + 1}. ${field(() => String(record.type))}: ${field(() => String(record.status))}${field(() => (record.reason === undefined ? '' : ` (${String(record.reason)})`), ` (${UNPRINTABLE_ERROR})`)}, textAfter ${field(() => pyRepr(record.textAfter))}${field(() => (record.keys === undefined ? '' : `, keys ${record.keys.length > 0 ? record.keys.join(' ') : 'none'}`))}`,
  )
  return new Error(
    `${guardedErrorMessage(error)}\nSteps:\n${lines.join('\n')}`,
    {cause: error},
  )
}

// Each field of a step line is converted on its own, so a field that cannot be shown never replaces the
// error or the other fields.
function field(convert: () => string, fallback = UNPRINTABLE_ERROR): string {
  try {
    return convert()
  } catch {
    return fallback
  }
}

export interface KeyboardPage {
  url: string
  onReverse?: (port: string) => void
}

/**
 * Open the page in Chrome, tap its field and wait until Gboard shows a layout. With `keyboard`, switch
 * Gboard to that language's layout, and without it leave Gboard on the layout it opened on.
 */
export async function openKeyboard(
  name: string,
  {
    url: pageUrl,
    onReverse,
    keyboard,
    layout,
    out,
  }: KeyboardPage &
    Pick<ResolvedRunOptions, 'out'> &
    Partial<Pick<ResolvedRunOptions, 'keyboard' | 'layout'>>,
  connect: () => Promise<Device>,
  result: Record<string, unknown>,
  previousChrome?: string[],
  screenshots = true,
  onTimeline?: () => void,
): Promise<Device> {
  if (keyboard !== undefined) {
    regionalKeyboard(keyboard)
  }
  const port = localhostPort(pageUrl)
  if (port !== undefined) {
    await adb(['reverse', `tcp:${port}`, `tcp:${port}`])
    onReverse?.(port)
  }
  await adb([
    'forward',
    `tcp:${CDP_PORT}`,
    'localabstract:chrome_devtools_remote',
  ])
  phase('adb reverse/forward set')

  let device = await connect()
  device.waitTimeout = 10
  // Each attempt starts a fresh UiAutomator server, and its first call can land before it listens.
  let info: Record<string, unknown> | undefined
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      info = await device.info()
      break
    } catch (error) {
      throwIfAborted()
      throwIfStrictLoss(error)
      phase(`uiautomator2 not ready (${attempt + 1}): ${describeError(error)}`)
      await sleep(2)
      device = await connect()
    }
  }
  info ??= await device.info()
  phase(
    `uiautomator2 up: ${pyStr(info.productName)} ${pyRepr(await device.windowSize()).replace(/^\[(.*)\]$/, '($1)')}`,
  )

  const url = openedPageUrl(pageUrl)
  setCurrentUrl(url)
  await openInChrome(url)
  phase('chrome launched')
  // Chrome draws a first-run or promo screen some time after its activity starts, and nothing signals
  // that none is coming.
  await sleep(4)
  await dismissChromeScreens(device)
  phase(`foreground: ${pyRepr(await device.appCurrent())}`)
  if (previousChrome !== undefined) {
    await checkFreshChrome(previousChrome)
  }

  await waitForPage()
  phase(`page loaded: ${pyStr(await cdpEval('location.href'))}`)

  await dismissAnr(device)
  phase(`before field lookup: ${pyRepr(await device.appCurrent())}`)
  if (screenshots) {
    await device.screenshot(`${out}/${name}-loaded`)
  }
  if ((await device.appCurrent()).package !== CHROME) {
    await openInChrome(url)
    await waitForChrome(device)
    phase(`re-foregrounded: ${pyRepr(await device.appCurrent())}`)
    // The reopened document may not have called `connectJar` yet, and the field expressions cannot see
    // its field until it has.
    await waitForPage()
  }
  // Chrome exposes the field as an EditText. Tapping it focuses it and raises Gboard.
  // Web content is not reliably in the UiAutomator tree, so locate the field through the page and tap it on screen.
  const [screenWidth, screenHeight] = await device.windowSize()
  const tapField = async () => {
    // Dump first: it is the slow read, and the page is measured as late as possible before the touch.
    const frame = androidFrame(await device.dumpHierarchy())
    const field = (await evalOnField(FIELD_RECT)) as FieldRect
    const [tapX, tapY] = fieldPoint(field, frame, true)
    phase(
      `field rect ${pyRepr(field)}, tapping ${tapX},${tapY} on ${screenWidth}x${screenHeight}`,
    )
    await device.click(tapX, tapY)
  }
  await tapField()
  await waitForFieldFocus()
  if ((await evalOnField(FOCUS_FIELD)) === 'timeline') {
    onTimeline?.()
  }
  phase(`field focused: activeElement=${pyRepr(await cdpEval(FIELD_FOCUSED))}`)
  let shown = false
  let inputMethodDump = ''
  for (let tap = 0; tap < 4; tap++) {
    for (let check = 0; check < 6; check++) {
      inputMethodDump = await adb(['shell', 'dumpsys', 'input_method'])
      shown =
        inputMethodDump.includes('mInputShown=true') ||
        inputMethodDump.includes('mIsInputViewShown=true')
      if (shown) {
        break
      }
      await sleep(1)
    }
    if (shown) {
      break
    }
    phase(
      `keyboard not shown after tap ${tap + 1}, foreground ${pyRepr(await device.appCurrent())}, tapping again`,
    )
    await dismissAnr(device)
    if ((await device.appCurrent()).package !== CHROME) {
      await openInChrome(url)
      await waitForChrome(device)
    }
    await tapField()
  }
  const focus = (await adb(['shell', 'dumpsys', 'window']))
    .split(/\r?\n/)
    .filter(
      (line) =>
        line.includes('mCurrentFocus') || line.includes('mInputMethodWindow'),
    )
    .map((line) => line.trim())
  phase(`ime shown=${pyRepr(shown)}, windows: ${pyRepr(focus)}`)
  phase(
    `gboard in a11y tree: ${pyRepr(await device.find({packageName: GBOARD}).exists())}, chrome in a11y tree: ${pyRepr(await device.find({packageName: CHROME}).exists())}`,
  )
  if (!shown) {
    writeArtifact(`${out}/${name}-ims.txt`, inputMethodDump)
    throw new Error('Gboard window did not appear')
  }
  phase('keyboard visible')
  // Normalize a symbol layout left by an earlier attempt before checking the language.
  await gboardNodes(device, keyboard !== undefined)

  writeArtifact(`${out}/${name}-keyboard.xml`, await device.dumpHierarchy())
  if (screenshots) {
    await device.screenshot(`${out}/${name}-keyboard`)
  }
  const keys =
    keyboard === undefined
      ? await gboardKeys(device)
      : await ensureLanguage(device, {
          keyboard,
          name,
          out,
          layout,
        })
  const labels = pySorted(keys.keys())
  result.gboard_labels = labels
  phase(
    `keys found: ${labels.length} labels, sample ${pyRepr(labels.slice(0, 40))}`,
  )

  return device
}

/** Drive the steps between page boundaries, recording failed and skipped steps before rethrowing. */
async function runSteps(
  device: Device,
  name: string,
  result: Record<string, unknown>,
  steps: Step[],
  {
    timeline,
    records,
    keyboard,
    out,
    hooks,
    onTaps,
    keyMap,
  }: {
    timeline: Timeline | undefined
    records: StepRecord[]
    keyboard: string
    out: string
    keyMap?: KeyMap | undefined
    hooks?: AttemptHooks | undefined
    /** Called with the list of steps once the first begins. Each step's keys are added as they are tapped and its events once it is read, so the list holds the steps so far when one throws. */
    onTaps?: ((taps: StepTaps[]) => void) | undefined
  },
): Promise<{
  /** The text at the boundary after the field took focus, before the first step. */
  initialText: string | null
  state?: Json
  text: string | null
  selection: GraphemeSelection | null
  events: PageEvent[]
  taps: StepTaps[]
}> {
  const taps: StepTaps[] = []
  let last = await readBoundary()
  if (timeline) {
    await timeline.checkpoint('baseline')
  }
  const initialText = last.state.text
  const firstEnd = last.state.events.length
  let eventsBefore = firstEnd
  let readingStart: number | undefined
  let history: SplitHistory | undefined
  for (const [index, step] of steps.entries()) {
    const position = index + 1
    const entry: StepTaps = {keys: [], events: []}
    taps.push(entry)
    if (taps.length === 1) {
      onTaps?.(taps)
    }
    const beforeText = last.state.text
    let after: PageState
    try {
      if (timeline) {
        timeline.step = position
        timeline.phase = 'action'
      }
      if (step.type === 'compose' && step.letters.length > 0) {
        readingStart ??= eventsBefore
      }
      await runStep(
        device,
        name,
        result,
        step,
        position,
        out,
        hooks,
        entry.keys,
        keyMap,
        readingStart,
        step.type === 'compose' && step.letters.length > 0 && history?.afterPage
          ? {...history, eventsBefore}
          : undefined,
      )
      if (timeline) {
        timeline.phase = 'boundary'
      }
      last = await readBoundary()
      after = last.state
      if (keyMap && step.type === 'compose') {
        throwOnUnexpectedDigit(after.text, (beforeText ?? '') + step.letters)
      }
      result[`after${position}`] = after
    } catch (error) {
      // A step whose `type` throws when read again leaves the records of the steps before it, so the
      // step's error still propagates.
      currentInspection().guard(() => {
        const failed = failedStepRecords(
          steps,
          index,
          guardedErrorRepr(thrownValue(error)),
          entry.keys,
        )
        if (isInstance(error, CompositionSplitError)) {
          entry.events = error.events
          failed[0]!.events = entry.events
        }
        records.push(...failed)
      }, undefined)
      throw error
    }
    entry.events = after.events.slice(eventsBefore)
    if (keyboard === 'ja-JP') {
      history = splitHistory(history, step, last, entry.events, firstEnd)
    }
    records.push({
      type: step.type,
      status: 'done',
      textAfter: after.text,
      ...(Object.hasOwn(after, 'state') ? {stateAfter: after.state} : {}),
      selectionAfter: last.selection,
      focusedAfter: last.focused,
      events: entry.events,
      keys: [...entry.keys],
    })
    eventsBefore = after.events.length
    if (timeline) {
      await timeline.checkpoint('boundary')
    }
    if (step.type === 'compose' && step.commit !== 'none') {
      readingStart = undefined
    }
  }
  if (timeline) {
    await timeline.checkpoint('finish')
  }
  result.state = last.state
  return {
    initialText,
    text: last.state.text,
    ...(Object.hasOwn(last.state, 'state') ? {state: last.state.state} : {}),
    selection: last.selection,
    events: last.state.events.slice(firstEnd),
    taps,
  }
}

export function failedStepRecords(
  steps: Step[],
  index: number,
  reason: string,
  keys: string[],
): StepRecord[] {
  return steps.slice(index).map((step, offset) => ({
    type: step.type,
    status: offset === 0 ? 'failed' : 'skipped',
    reason: offset === 0 ? reason : `step ${index + 1} failed`,
    textAfter: null,
    selectionAfter: null,
    focusedAfter: null,
    events: [],
    keys: offset === 0 ? [...keys] : [],
  }))
}

type Boundary = {
  state: PageState
  rawSelection: ReturnType<Bridge['selection']>
  selection: GraphemeSelection | null
  focused: boolean | null
}

/**
 * The page's state, the field's selection in grapheme clusters and whether the field has focus, from one
 * `FIELD_BOUNDARY` evaluation. Focus is `null` when the reply does not say. It waits for a page that is not
 * connected, unless `wait` is false, when it reads once and is `null` for such a page.
 */
async function readBoundary(): Promise<Boundary>
async function readBoundary(wait: false): Promise<Boundary | null>
async function readBoundary(wait = true): Promise<Boundary | null> {
  const reply = wait
    ? await evalOnField(FIELD_BOUNDARY)
    : await cdpEval(FIELD_BOUNDARY)
  if (reply === null) {
    return null
  }
  const {state, selection, focused} = reply as {
    state: PageState
    selection: Boundary['rawSelection']
    focused: unknown
  }
  return {
    state,
    rawSelection: selection,
    selection: graphemeSelection(selection),
    focused: typeof focused === 'boolean' ? focused : null,
  }
}

/**
 * Drive one step on Gboard. With `hooks`, the step marks the attempt's input sent before each tap
 * that types. A candidate Gboard does not offer fails the step.
 */
async function runStep(
  device: Device,
  name: string,
  result: Record<string, unknown>,
  step: Step,
  position: number,
  out: string,
  hooks: AttemptHooks | undefined,
  sent: string[],
  keyMap: KeyMap | undefined,
  readingStart: number | undefined,
  continuation: Continuation | undefined,
): Promise<void> {
  const tap = (label: string, center: [number, number], id?: string) => {
    sent.push(label)
    // A Shift tap types nothing, so a fault after it still leaves the page as it was.
    if (hooks !== undefined && id !== SHIFT_ID) {
      hooks.inputSent = true
    }
    return device.click(...center)
  }
  switch (step.type) {
    case 'page':
      await evalOnField(pageAction(step.name, step.args ?? null), false)
      return
    case 'compose':
    case 'type':
      return compose(device, name, result, {
        readingStart,
        continuation,
        letters: step.type === 'compose' ? step.letters : step.text,
        literal: step.type === 'type',
        keyMap,
        mappedTap: (key, typed) => {
          if (typed === undefined) {
            sent.push(key.label)
            return device.click(...key.center)
          }
          return tap(key.id === 'key_pos_space' ? 'Space' : typed, key.center)
        },
        commit: step.type === 'compose' ? step.commit : 'none',
        position,
        out,
        tap,
      })
    case 'enter':
      await tapRole(device, 'enter', tap)
      await settle(device, name, out, position)
      return
    case 'backspace':
      for (let press = 0; press < (step.times ?? 1); press++) {
        await tapRole(device, 'delete', tap)
      }
      await settle(device, name, out, position)
      return
    case 'tapCaret':
      await tapCaret(androidCaret(device, hooks, sent))
      await device.screenshot(`${out}/${name}-after${position}`)
      return
    case 'tapPage': {
      const method = (
        await adb([
          'shell',
          'settings',
          'get',
          'secure',
          'default_input_method',
        ])
      ).trim()
      const ime = method.split('/')[0]
      if (!ime || !method.includes('/')) {
        throw new Error(`cannot read the active IME package from ${method}`)
      }
      await tapPage(
        {
          ...androidGlyph(device, hooks, sent),
          read: async (selector) =>
            (await evalOnField(readTargetExpression(selector))) as PageRead,
          sources: async () => [
            await device.dumpHierarchy(false),
            await device.dumpHierarchy(false),
          ],
          frame: androidFrame,
          coverage: (nodes) => androidCoverage(nodes, ime),
          unit: (read) => read.devicePixelRatio,
          tap: ([x, y]) => device.clickOnce(x, y),
          arrived: async () => (await cdpEval(PAGE_ARRIVAL)) as boolean | null,
        },
        step.selector,
      )
      await device.screenshot(`${out}/${name}-after${position}`)
      return
    }
    case 'tap':
    case 'doubleTap':
    case 'longPress':
      await touchGlyph(androidGlyph(device, hooks, sent), step.at, step.type)
      await device.screenshot(`${out}/${name}-after${position}`)
      return
  }
}

/**
 * Native gestures on a grapheme on Android: the page over CDP, Chrome's hierarchy and non-restarting touches over u2.
 */
function androidGlyph(
  device: Device,
  hooks: AttemptHooks | undefined,
  sent: string[],
): GlyphBackend {
  return {
    read: async (at) =>
      (await evalOnField(readTargetExpression(at))) as GlyphRead,
    frame: async () => androidFrame(await device.dumpHierarchy()),
    unit: (read) => read.devicePixelRatio,
    markSent: (label) => {
      sent.push(label)
      if (hooks !== undefined) {
        hooks.inputSent = true
      }
    },
    touch: async ([x, y], gesture) => {
      if (gesture === 'longPress') {
        return device.holdOnce(x, y, LONG_PRESS_MS)
      }
      await device.clickOnce(x, y)
      if (gesture === 'doubleTap') {
        await device.clickOnce(x, y)
      }
    },
    touches: async () => (await cdpEval(TOUCHES)) as Touches | null,
    settle: async () => (await cdpEval(SETTLE)) as number | null,
    selection: async () => (await readBoundary()).selection,
    pause: (milliseconds) => sleep(milliseconds / 1000),
    stopped: () => currentSignal()?.aborted ?? false,
    log: phase,
  }
}

/** The caret tap on Android: the page over CDP, Chrome's hierarchy over u2, and one u2 click. */
function androidCaret(
  device: Device,
  hooks: AttemptHooks | undefined,
  sent: string[],
): CaretBackend {
  return {
    read: async () => (await evalOnField(READ_CARET)) as CaretRead,
    frame: async () => androidFrame(await device.dumpHierarchy()),
    unit: (read) => read.devicePixelRatio,
    markSent: () => {
      sent.push(CARET_KEY)
      if (hooks !== undefined) {
        hooks.inputSent = true
      }
    },
    tap: ([x, y]) => device.clickOnce(x, y),
    touchEnds: async () => {
      const count = await cdpEval(TOUCH_ENDS)
      return typeof count === 'number' ? count : null
    },
    selection: async () => (await readBoundary()).selection,
    pause: (milliseconds) => sleep(milliseconds / 1000),
    stopped: () => currentSignal()?.aborted ?? false,
    log: phase,
  }
}

/**
 * Throw a driver fault for a digit in `text` that `inputs` does not hold.
 *
 * A digit that neither the field's text before the first step nor the
 * letters hold can only come from a tap that landed as a long press on a key's number hint. A case with a
 * page action or a tap on a page control is not checked, since either may put any text in the field. An editor that produced one
 * every time would fault twice and fail the test, so a retry can only hide an editor that produces it
 * intermittently.
 */
function throwOnUnexpectedDigit(text: string | null, inputs: string): void {
  const digit = unexpectedDigit(text, inputs)
  if (digit !== undefined) {
    throw new MistapError(
      `mistap: digit ${digit} in typed text ${pyRepr(text)} that neither the starting text nor the letters hold`,
    )
  }
}

export async function dumpFailure(
  name: string,
  connect: () => Promise<Device>,
  out: string,
): Promise<void> {
  phase('FAILED, dumping screen')
  // `runInChrome` never hands its device back on failure.
  let device: Device
  try {
    device = await connect()
  } catch (error) {
    throwIfAborted()
    console.warn(`u2 connect for dump failed: ${describeError(error)}`)
    return
  }
  try {
    writeArtifact(`${out}/${name}-fail.xml`, await device.dumpHierarchy())
    await device.screenshot(`${out}/${name}-fail`)
  } catch (error) {
    throwIfAborted()
    console.warn(`dump failed: ${describeError(error)}`)
  }
}

/**
 * Force-stop Chrome. It throws when the attempt is cancelled or an adb process outlived SIGKILL, and in a
 * `jar(context).run()` call on adb's own error for a lost device, and logs any other failure.
 */
export async function closeChrome(): Promise<void> {
  await adb(['shell', 'am', 'force-stop', CHROME], CHROME_ADB_SECONDS).catch(
    (error: unknown) => {
      throwIfAborted()
      if (isInstance(error, ProcessNotStoppedError)) {
        throw error
      }
      throwIfStrictLoss(error)
      phase(`force-stop chrome failed: ${describeError(error)}`)
    },
  )
}

/**
 * Stop Chrome for the retry of a `jar(context).run()` call and wait for its old process to go: read its pid,
 * force-stop it and read the pid again until the old one is gone, reading no later than
 * `CHROME_ADB_SECONDS` after the force-stop. Returns the old pids, `[]` when no Chrome ran, for the retry's
 * `checkFreshChrome`. A force-stop that fails is only logged, since the reads after it decide whether
 * Chrome stopped, unless it failed on adb's own error for a lost device, which `closeChrome` throws in a
 * `jar(context).run()` call before any later pid read, so the call never retries on a device adb lost. Throws `ChromeNotRestarted` when the old
 * process outlives the reads or a pid cannot be read.
 */
export async function stopChromeForRetry(): Promise<string[]> {
  const old = await chromePids('before the restart', undefined)
  await closeChrome()
  const stopped = Date.now()
  for (;;) {
    const now = await chromePids('after the force-stop', old)
    if (!now.some((pid) => old.includes(pid))) {
      return old
    }
    if (
      Date.now() - stopped + PID_POLL_SECONDS * 1000 >
      CHROME_ADB_SECONDS * 1000
    ) {
      throw new ChromeNotRestarted(
        `the old Chrome still ran ${CHROME_ADB_SECONDS}s after the force-stop`,
        old,
        now,
      )
    }
    await sleep(PID_POLL_SECONDS)
  }
}

const PID_POLL_SECONDS = 0.5

/** Throw `ChromeNotRestarted` unless Chrome runs in a process that is not one of `old`. */
async function checkFreshChrome(old: string[]): Promise<void> {
  const now = await chromePids('after the relaunch', old)
  if (now.length === 0) {
    throw new ChromeNotRestarted(
      'no Chrome process ran after the relaunch',
      old,
      now,
    )
  }
  if (now.some((pid) => old.includes(pid))) {
    throw new ChromeNotRestarted(
      'the relaunched Chrome runs in the old process',
      old,
      now,
    )
  }
  phase(
    `fresh chrome for the retry: old pid ${pidList(old)}, new pid ${pidList(now)}`,
  )
}

/**
 * Chrome's main process ids, `[]` when none runs. `pidof` exits 1 when no process matches, so the device
 * shell prints its exit status and exits 0, and only an adb that failed exits otherwise. A read without
 * that status is no read.
 */
async function chromePids(
  when: string,
  old: string[] | undefined,
): Promise<string[]> {
  let output: string
  try {
    output = await adb(
      ['shell', `pidof ${CHROME}; echo pidof exit $?`],
      CHROME_PID_SECONDS,
    )
  } catch (error) {
    throwIfAborted()
    if (isInstance(error, ProcessNotStoppedError)) {
      throw error
    }
    const lost = adbLostDevice(error)
    throw new ChromeNotRestarted(
      lost === 'timeout'
        ? `adb timed out during the Chrome restart: adb shell pidof ${CHROME} ran past ${CHROME_PID_SECONDS}s ${when}`
        : `adb shell pidof ${CHROME} failed ${when}: ${describeError(error)}`,
      old,
      undefined,
      lost,
    )
  }
  const read = /^([\d\s]*)pidof exit ([01])\s*$/.exec(output)
  if (read === null) {
    throw new ChromeNotRestarted(
      `adb shell pidof ${CHROME} gave no pid ${when}: ${pyRepr(output)}`,
      old,
      undefined,
    )
  }
  return read[1]!.trim().split(/\s+/).filter(Boolean)
}

function pidList(pids: string[] | undefined): string {
  if (pids === undefined) {
    return 'unread'
  }
  return pids.length === 0 ? 'none' : pids.join(' ')
}

/**
 * The restart between the attempts did not show a fresh Chrome: the old process may still hold the first
 * attempt's page, where input that attempt sent can still land, so the retry must not type.
 */
export class ChromeNotRestarted extends Error {
  override name = 'ChromeNotRestarted'
  /** How a pid read failed when adb may have lost the device, see `adbLostDevice`. */
  readonly lost: AdbLoss | undefined
  constructor(
    reason: string,
    old: string[] | undefined,
    now: string[] | undefined,
    lost?: AdbLoss,
  ) {
    super(`${reason}, old pid ${pidList(old)}, new pid ${pidList(now)}`)
    this.lost = lost
  }
}

/**
 * The device's state from one `adb get-state`, under `DEVICE_STATE_SECONDS`: its stdout, `device` or
 * `offline` for instance, when it exited 0, its stderr, which names adb's error, when it failed, and
 * `undefined` when it was stopped or skipped. stdout alone names the state, since adb that starts its server
 * says so on stderr. It is skipped after the test timed out or next to a process that outlived SIGKILL. A
 * process of its own that outlives SIGKILL still throws.
 */
export async function readDeviceState(): Promise<string | undefined> {
  if (currentSignal()?.aborted || unstoppedProcesses().length > 0) {
    phase(
      'adb get-state skipped after the test timed out or next to a process that outlived SIGKILL',
    )
    return undefined
  }
  try {
    const {code, stdout, stderr} = await adbExit(
      ['get-state'],
      DEVICE_STATE_SECONDS,
    )
    const state = (code === 0 ? stdout : stderr || stdout).trim()
    phase(`adb get-state: exit ${code}, ${pyRepr(state)}`)
    return state
  } catch (error) {
    if (isInstance(error, ProcessNotStoppedError)) {
      throw error
    }
    phase(`adb get-state stopped: ${describeError(error)}`)
    return undefined
  }
}

/** The first digit in `text`, ASCII or full width, that `inputs` does not hold. */
export function unexpectedDigit(
  text: string | null,
  inputs: string,
): string | undefined {
  return [...(text ?? '')].find(
    (character) => /[0-9０-９]/.test(character) && !inputs.includes(character),
  )
}

const JA_HINTS = ['あ', 'かな', '変換', '空白', '確定', 'ABC', '記号']

/** Whether a Gboard dump's labels hold one of the Japanese layout's keys. */
export function isJapanese(keys: Iterable<string>): boolean {
  for (const key of keys) {
    if (JA_HINTS.some((hint) => key.includes(hint))) {
      return true
    }
  }
  return false
}

export type KeyboardState = 'japanese-qwerty' | 'banner' | 'other' | 'partial'

/**
 * What a Gboard dump's nodes show. A letter layout has a space key and either the Latin alphabet or
 * a switch to symbols and complete regional letter rows. The new-language banner covers the keyboard, so it
 * counts as shown on its own.
 */
export function keyboardState(nodes: PackageNode[]): KeyboardState {
  const keys = nodeKeys(nodes)
  if (
    [...keys.keys()].some((label) =>
      label.toLowerCase().startsWith('close the new language'),
    )
  ) {
    return 'banner'
  }
  const latin = LETTERS.every(
    (letter) => keys.has(letter) || keys.has(letter.toUpperCase()),
  )
  const regional =
    !latin &&
    nodes.some(({id}) => id === 'key_pos_switch_to_symbol') &&
    regionalLetterGrid(nodes)
  if ((!latin && !regional) || roleKey(nodes, 'space') === undefined) {
    return 'partial'
  }
  return isJapanese(keys.keys()) ? 'japanese-qwerty' : 'other'
}

function regionalLetterGrid(nodes: PackageNode[]): boolean {
  const rows: number[][] = []
  let hasNonAsciiLetter = false
  for (const {id, label} of nodes) {
    const cell = /^key_pos_(\d+)_(\d+)$/.exec(id)
    if (!cell) {
      continue
    }
    if (!/^\p{L}\p{M}*$/u.test(label)) {
      return false
    }
    hasNonAsciiLetter ||= !/^[a-z]$/i.test(label)
    const row = Number(cell[1])
    const columns = (rows[row] ??= [])
    columns.push(Number(cell[2]))
  }
  return (
    hasNonAsciiLetter &&
    rows.length >= 3 &&
    Array.from(rows).every((columns, row) => {
      // Gboard may reserve column zero of the last row for a separate Shift key.
      if (!columns || columns.length < 2) {
        return false
      }
      const [first] = columns.sort((a, b) => a - b)
      return (
        first !== undefined &&
        (first === 0 || (row === rows.length - 1 && first === 1)) &&
        columns.every((column, index) => column === first + index)
      )
    })
  )
}

export async function openInChrome(url: string): Promise<void> {
  await adb([
    'shell',
    shellQuote([
      'am',
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      url,
      CHROME,
    ]),
  ])
}

async function waitForPage(): Promise<void> {
  let lastError: unknown
  let notConnected = false
  for (let attempt = 0; attempt < 20; attempt++) {
    notConnected = false
    try {
      if ((await cdpEval('document.readyState')) === 'complete') {
        if ((await cdpEval('typeof window.__thumbjar')) === 'object') {
          return
        }
        notConnected = true
      }
    } catch (error) {
      throwIfAborted()
      if (isInstance(error, PageExceptionError)) {
        throw error
      }
      throwIfStrictLoss(error)
      lastError = error
      phase(`cdp not ready: ${describeError(error)}`)
      try {
        const pageTargets = await targets(5)
        const described = pageTargets
          .map(
            (target) =>
              `${pyStr(target.type)} ${pyStr(target.url)} attached=${pyRepr(target.attached)}`,
          )
          .join('; ')
        phase(`targets: ${described}`)
      } catch (targetsError) {
        throwIfAborted()
        throwIfStrictLoss(targetsError)
        phase(`targets unavailable: ${describeError(targetsError)}`)
      }
    }
    await sleep(1)
  }
  if (notConnected) {
    throw new Error(NOT_CONNECTED)
  }
  throw new Error(
    `page never loaded over CDP: ${lastError === undefined ? 'None' : describeError(lastError)}`,
  )
}

export {NOT_CONNECTED}

async function waitForChrome(device: Device): Promise<void> {
  for (let check = 0; check < 20; check++) {
    if ((await device.appCurrent()).package === CHROME) {
      return
    }
    await sleep(0.5)
  }
}

/** Wait for the tap to focus the field. A tap that misses it is followed by the forced focus anyway. */
async function waitForFieldFocus(): Promise<void> {
  for (let check = 0; check < 12; check++) {
    if ((await cdpEval(FIELD_FOCUSED)) === true) {
      return
    }
    await sleep(0.25)
  }
}

// Chrome's first-run and promo screens, in case the command-line flags are ignored on this build.
const FRE_BUTTONS = [
  'Use without an account',
  'Accept & continue',
  'No thanks',
  'No, thanks',
  'Got it',
  'Continue',
  'Skip',
]

async function dismissChromeScreens(device: Device): Promise<void> {
  for (let screen = 0; screen < 6; screen++) {
    let hit: string | undefined
    for (const button of FRE_BUTTONS) {
      if (await device.find({packageName: CHROME, text: button}).exists()) {
        hit = button
        break
      }
    }
    if (!hit) {
      return
    }
    phase(`chrome screen: tapping ${pyRepr(hit)}`)
    let staleError: RPCError | undefined
    for (let attempt = 0; ; attempt++) {
      try {
        await device.find({packageName: CHROME, text: hit}).click()
        break
      } catch (error) {
        if (
          !isInstance(error, RPCError) ||
          !error.message.includes('StaleObjectException')
        ) {
          throw error
        }
        // `UiObject.click` sends the tap after the RPCs that can raise a stale error, so retrying cannot double-tap.
        staleError ??= error
        if (!(await device.find({packageName: CHROME, text: hit}).exists())) {
          break
        }
        if (attempt >= 2) {
          throw staleError
        }
      }
    }
    await waitUntilGone(device, {packageName: CHROME, text: hit})
  }
}

/** Tap Wait on any "isn't responding" dialog. It steals window focus, so the keyboard never shows. */
export async function dismissAnr(device: Device): Promise<number> {
  let dismissed = 0
  for (let dialog = 0; dialog < 5; dialog++) {
    if (!(await device.find({textContains: "isn't responding"}).exists())) {
      break
    }
    const title = await device
      .find({textContains: "isn't responding"})
      .getText()
    await device.find({text: 'Wait'}).click()
    dismissed += 1
    phase(`dismissed ANR dialog: ${pyStr(title)}`)
    await waitUntilGone(device, {text: 'Wait'})
  }
  return dismissed
}

async function waitUntilGone(
  device: Device,
  fields: Parameters<Device['find']>[0],
): Promise<void> {
  for (let check = 0; check < 10; check++) {
    if (!(await device.find(fields).exists())) {
      return
    }
    await sleep(0.5)
  }
}

/** Map of content-desc/text -> bounds center for every node in Gboard's window, from `gboardNodes`. */
export async function gboardKeys(device: Device): Promise<Keys> {
  return nodeKeys(await gboardNodes(device))
}

/**
 * Every labelled node in Gboard's window.
 *
 * A dump taken mid-redraw can hold only part of the keyboard, or no Gboard nodes at all, so dump again
 * until it holds a whole layout or the new-language banner. After eight dumps, return the last one.
 */
export async function gboardNodes(
  device: Device,
  lettersPage = false,
  resourceIds?: Set<string>,
): Promise<PackageNode[]> {
  let nodes: PackageNode[] = []
  for (let attempt = 0; attempt < 8; attempt++) {
    const xml = await device.dumpHierarchy()
    resourceIds?.clear()
    nodes = packageNodes(
      lettersPage ? await restoreLetterPage(device, xml) : xml,
      GBOARD,
      resourceIds,
    )
    if (keyboardState(nodes) !== 'partial') {
      return nodes
    }
    phase(
      `a11y dump incomplete, ${nodeKeys(nodes).size} Gboard nodes (attempt ${attempt + 1}), retrying`,
    )
    await sleep(1.5)
  }
  return nodes
}

function visibleKeySet(nodes: PackageNode[]): Set<string> {
  return new Set(
    nodes.map(({label, id}) =>
      JSON.stringify([label, id.startsWith('key_pos_') ? id : '']),
    ),
  )
}

/** Wait for a complete, changed keyboard after a switch or banner dismissal. */
async function waitForChangedKeys(
  device: Device,
  previous: Set<string>,
): Promise<void> {
  for (let check = 0; check < 10; check++) {
    const nodes = packageNodes(await device.dumpHierarchy(), GBOARD)
    if (keyboardState(nodes) !== 'partial') {
      const current = visibleKeySet(nodes)
      if (
        current.size !== previous.size ||
        [...current].some((key) => !previous.has(key))
      ) {
        return
      }
    }
    await sleep(0.5)
  }
}

async function tapKey(
  device: Device,
  label: string,
  tap: (label: string, center: [number, number]) => Promise<void> = (
    _label,
    center,
  ) => device.click(...center),
  keys?: Keys,
): Promise<void> {
  keys ??= await gboardKeys(device)
  for (const candidate of [label, label.toUpperCase()]) {
    const center = keys.get(candidate)
    if (center) {
      await tap(candidate, center)
      // Paces taps at a typist's speed. Gboard gives no signal that it has handled a tap, and the page only
      // sees the taps that produce text.
      await sleep(0.4)
      return
    }
  }
  throw new Error(
    `no Gboard node labelled ${pyRepr(label)}, labels: ${pyRepr(pySorted(keys.keys()).slice(0, 80))}`,
  )
}

/** The id of Gboard's Shift key, labelled `Shift` while it is off and `Shift enabled` while it is on. */
const SHIFT_ID = 'key_pos_shift'

/** How many dumps Gboard's letters get to show the case a Shift tap switched them to, half a second apart. */
const SHIFT_DUMPS = 8

/**
 * Whether Gboard's letter keys show capitals, read off the letter keys' labels, `undefined` when they show
 * neither every capital nor every lowercase letter. Gboard labels its letters with capitals while Shift is
 * on, by a tap or by auto-capitalisation at the start of a field or a sentence, and with lowercase letters
 * while it is off.
 */
export function shifted(keys: Keys): boolean | undefined {
  if (LETTERS.every((letter) => keys.has(letter.toUpperCase()))) {
    return true
  }
  if (LETTERS.every((letter) => keys.has(letter))) {
    return false
  }
  return undefined
}

/**
 * Tap the key of the English letter `letter` in its own case: when Gboard's letters show the other case,
 * tap Shift first and wait for them to show this one. A Shift tap goes through `tap`, as it is part of
 * what the step typed. Gboard releases a tapped Shift after the next letter, so each capital takes its own
 * tap, and a lowercase letter where Gboard capitalises by itself takes a tap that turns Shift off.
 * `afterCapital` says the key tapped just before was a capital, whose Shift Gboard has released while the
 * first dump after it can still show capitals.
 */
async function typeLetter(
  device: Device,
  letter: string,
  tap: (label: string, center: [number, number], id?: string) => Promise<void>,
  afterCapital: boolean,
): Promise<void> {
  const capital = letter !== letter.toLowerCase()
  let tapped = false
  // The case the dump before showed, `undefined` before the first.
  let previous: boolean | undefined
  for (let dump = 0; ; dump++) {
    const keys = await gboardKeys(device)
    const state = shifted(keys)
    // Capitals right after a capital count once a second dump in a row shows them, or once Shift was tapped
    // here, since the dump before a Shift tap shows lowercase: the first can be from before Gboard released
    // the last capital's Shift, and a capital tapped on it would type lowercase.
    const settled = !(capital && afterCapital) || tapped || previous === true
    if (state === capital && settled) {
      await tapKey(device, letter, tap, keys)
      return
    }
    const wrong = previous === !capital
    if (dump === SHIFT_DUMPS) {
      throw new Error(
        `Gboard's letters did not show ${capital ? 'capitals' : 'lowercase letters'} after Shift, labels: ${pyRepr(pySorted(keys.keys()).slice(0, 80))}`,
      )
    }
    // Shift is tapped once, and only on the second dump in a row that shows the other case: the first
    // can still show the case from before the last letter released a tapped Shift. A dump that shows
    // neither case, or the old case while Gboard redraws after the tap, is read again. A second tap soon
    // after the first could lock capitals.
    if (!tapped && state === !capital && wrong) {
      const shift = packageNodes(await device.dumpHierarchy(), GBOARD).find(
        (node) => node.id === SHIFT_ID,
      )
      if (shift === undefined) {
        throw new Error(
          `no Gboard Shift key to type ${pyRepr(letter)}, labels: ${pyRepr(pySorted(keys.keys()).slice(0, 80))}`,
        )
      }
      await tap(shift.label, shift.center, shift.id)
      tapped = true
    }
    previous = state
    await sleep(0.5)
  }
}

/** The ids Gboard gives its key to the next language, on the Japanese QWERTY layout and on the others. */
const LANGUAGE_KEY_IDS = [
  'key_pos_qwerty_globe',
  'key_pos_switch_to_next_language',
]

/**
 * The id of Android's own button to switch input methods, which its navigation bar under the keyboard shows
 * only while there is another input method or language to switch to.
 */
const IME_SWITCHER_ID = 'android:id/input_method_nav_ime_switcher'

/** The id of the candidate strip's button to show more candidates, there only while letters are composing. */
const MORE_CANDIDATES_ID = 'key_pos_show_more_candidates'

/**
 * Gboard's key to its next language, `undefined` when the dump shows none. With one language Gboard puts
 * its emoji key in the language key's place under the same id, and Android shows no switcher button. While
 * Japanese letters are composing, the candidate strip shows and Gboard puts a question mark key there.
 */
export function languageKey(nodes: PackageNode[]): PackageNode | undefined {
  return nodes.some((node) => node.id === IME_SWITCHER_ID) &&
    !nodes.some((node) => node.id === MORE_CANDIDATES_ID)
    ? nodes.find((node) => LANGUAGE_KEY_IDS.includes(node.id))
    : undefined
}

/** Check that preparation selected the project’s subtype and return its visible keys. */
export async function ensureLanguage(
  device: Device,
  {
    keyboard,
    name,
    out,
    layout,
  }: {
    keyboard: string
    name: string
    out: string
    layout?: string | undefined
  },
): Promise<Keys> {
  regionalKeyboard(keyboard)
  let wantedHash: string | undefined
  try {
    const prepared = JSON.parse(
      readFileSync(join(out, 'gboard-layout.json'), 'utf8'),
    ) as {keyboard?: string; layout?: string; hash?: string}
    if (
      prepared.keyboard === keyboard &&
      (composes(keyboard) || prepared.layout === layout)
    ) {
      wantedHash = prepared.hash
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  if (wantedHash === undefined) {
    throw new Error(
      `Gboard layout for ${keyboard}${layout === undefined ? '' : ` (${layout})`} was not set by preparation in out/gboard-layout.json.`,
    )
  }
  const selected = await selectedGboardSubtype()
  if (
    selected.hash !== wantedHash ||
    !matchesKeyboard(selected.tag, keyboard)
  ) {
    throw new Error(
      `Setup did not leave the emulator on the project's language: wanted ${keyboard} (${wantedHash}), selected ${describeSubtype(selected)}.`,
    )
  }

  const keys = nodeKeys(await gboardNodesAfterLanguageBanner(device, name, out))
  if (composes(keyboard) && !keys.has('k') && !keys.has('K')) {
    throw new Error(
      `japanese layout is not romaji QWERTY, labels ${pyRepr(pySorted(keys.keys()).slice(0, 60))}`,
    )
  }
  phase(`Gboard layout active for ${keyboard}`)
  return keys
}

/** Read the keyboard after dismissing Gboard’s installation banner, if present. */
export async function gboardNodesAfterLanguageBanner(
  device: Device,
  name: string,
  out: string,
): Promise<PackageNode[]> {
  const nodes = await gboardNodes(device)
  const keys = nodeKeys(nodes)
  const banner = [...keys.keys()].find((label) =>
    label.toLowerCase().startsWith('close the new language'),
  )
  if (banner !== undefined) {
    writeArtifact(`${out}/${name}-lang-0.xml`, await device.dumpHierarchy())
    phase('closing the new language banner')
    await device.click(...keys.get(banner)!)
    await waitForChangedKeys(device, visibleKeySet(nodes))
    return gboardNodes(device)
  }
  return nodes
}

function openReading(
  events: PageEvent[],
  from: number | undefined,
): string | undefined {
  if (from === undefined || !Array.isArray(events)) {
    return undefined
  }
  let started = false
  let reading: unknown
  for (const event of events.slice(from)) {
    if (event.type === 'compositionstart') {
      if (started) {
        return undefined
      }
      started = true
    } else if (started && event.type === 'compositionend') {
      return undefined
    } else if (started && event.type === 'compositionupdate') {
      reading = event.data
    }
  }
  return typeof reading === 'string' && reading.length > 0 ? reading : undefined
}

async function scanBoundary() {
  return (await cdpEval(FIELD_BOUNDARY, false).catch((error: unknown) => {
    throwIfAborted()
    if (isInstance(error, PageExceptionError)) {
      throw error
    }
    throwIfStrictLoss(error)
    return null
  })) as {
    state: PageState
    selection: {text: string | null; anchor: number; focus: number} | null
    focused: boolean
  } | null
}

async function fieldWithReading(
  reading: string,
  from: number | undefined,
): Promise<string | undefined> {
  const boundary = await scanBoundary()
  if (boundary?.focused !== true || !boundary.selection) {
    return undefined
  }
  const {state, selection} = boundary
  return openReading(state.events, from) === reading &&
    typeof selection.text === 'string' &&
    Number.isInteger(selection.focus) &&
    selection.focus <= selection.text.length &&
    selection.text.endsWith(reading, selection.focus)
    ? selection.text
    : undefined
}

type SplitHistory = {
  reading: string
  text: string
  offset: number
  events: PageEvent[]
  afterPage: boolean
}

type Continuation = SplitHistory & {eventsBefore: number}

function splitHistory(
  previous: SplitHistory | undefined,
  step: Step,
  boundary: Boundary,
  events: PageEvent[],
  firstEnd: number,
): SplitHistory | undefined {
  const {state, rawSelection, focused} = boundary
  const text = rawSelection?.text
  const offset = rawSelection?.focus
  if (
    !focused ||
    typeof text !== 'string' ||
    state.text !== text ||
    typeof offset !== 'number' ||
    !Number.isInteger(offset) ||
    offset !== rawSelection?.anchor ||
    offset > text.length
  ) {
    return undefined
  }
  let reading: string | undefined
  if (step.type === 'compose' && step.commit === 'none' && step.letters) {
    const prior = state.events.slice(
      firstEnd,
      state.events.length - events.length,
    )
    const lastComposition = prior.findLast(
      (event) =>
        event.type === 'compositionstart' || event.type === 'compositionend',
    )
    if (
      lastComposition?.type === 'compositionstart' ||
      events.some(
        (event) =>
          event.type === 'compositionend' ||
          (event.type === 'input' &&
            (event.inputType !== 'insertCompositionText' ||
              event.isComposing !== true)),
      )
    ) {
      return undefined
    }
    reading = openReading(events, 0)
  } else if (
    step.type === 'page' &&
    previous &&
    events.every(
      (event) => event.type === 'keyup' || event.type === 'keydown',
    ) &&
    isDeepStrictEqual(
      state.events.slice(0, previous.events.length),
      previous.events,
    )
  ) {
    reading = previous.reading
  }
  if (
    !reading ||
    !text.endsWith(reading, offset) ||
    text.indexOf(reading) !== text.lastIndexOf(reading)
  ) {
    return undefined
  }
  return {
    reading,
    text,
    offset,
    events: state.events,
    afterPage: step.type === 'page',
  }
}

function splitUpdate(
  events: PageEvent[],
  {text, offset}: Continuation,
): string | undefined {
  let started = false
  let update: string | undefined
  let pending = false
  for (const event of events) {
    switch (event.type) {
      case 'keydown':
      case 'keyup':
        break
      case 'compositionstart': {
        const selection = event.selection as {
          anchor: number
          focus: number
        } | null
        if (
          started ||
          event.text !== text ||
          selection?.anchor !== offset ||
          selection.focus !== offset
        ) {
          return undefined
        }
        started = true
        break
      }
      case 'compositionupdate':
        if (
          !started ||
          pending ||
          typeof event.data !== 'string' ||
          !event.data
        ) {
          return undefined
        }
        update = event.data
        pending = true
        break
      case 'beforeinput':
      case 'input':
        if (
          !pending ||
          event.inputType !== 'insertCompositionText' ||
          event.isComposing !== true ||
          event.data !== update
        ) {
          return undefined
        }
        pending = event.type === 'beforeinput'
        break
      default:
        return undefined
    }
  }
  return pending ? undefined : update
}

async function compositionSplit(history: Continuation, composing: PageState) {
  const boundary = await scanBoundary()
  if (boundary?.focused !== true || !boundary.selection) {
    return undefined
  }
  const {state, selection} = boundary
  const {text, offset, eventsBefore, reading} = history
  if (
    !Array.isArray(state.events) ||
    !Array.isArray(composing.events) ||
    !isDeepStrictEqual(
      composing.events.slice(0, eventsBefore),
      history.events,
    ) ||
    !isDeepStrictEqual(
      state.events.slice(0, composing.events.length),
      composing.events,
    )
  ) {
    return undefined
  }
  const events = state.events.slice(eventsBefore)
  const update = splitUpdate(events, history)
  if (!update) {
    return undefined
  }
  const expected = text.slice(0, offset) + update + text.slice(offset)
  if (
    selection.text !== expected ||
    state.text !== expected ||
    selection.anchor !== offset + update.length ||
    selection.focus !== selection.anchor
  ) {
    return undefined
  }
  return {reading, offset, update, events, text: expected}
}

async function scanCandidates(
  device: Device,
  wanted: string,
  composing: PageState,
  from: number | undefined,
  continuation: Continuation | undefined,
) {
  const reading = openReading(composing.events, from)
  const ids = new Set<string>()
  let earlier = false
  for (let check = 0; ; check++) {
    const nodes = await gboardNodes(device, false, ids)
    const keys = nodeKeys(nodes)
    if (keys.has(wanted)) {
      return {keys}
    }
    const final = check === 6
    const evidence: Promise<string | undefined> | undefined =
      reading &&
      (!earlier || final) &&
      ids.has(`${GBOARD}:id/key_pos_header_access_points_menu`) &&
      !ids.has(`${GBOARD}:id/${MORE_CANDIDATES_ID}`) &&
      keyboardState(nodes) === 'japanese-qwerty'
        ? fieldWithReading(reading, from)
        : undefined
    if (final) {
      const text = await evidence
      const split =
        continuation &&
        ids.has(`${GBOARD}:id/${MORE_CANDIDATES_ID}`) &&
        keyboardState(nodes) === 'japanese-qwerty'
          ? await compositionSplit(continuation, composing)
          : undefined
      return {keys, ended: earlier ? text : undefined, split}
    }
    const [text] = await Promise.all([evidence, sleep(0.5)])
    if (text !== undefined) {
      earlier = true
    }
  }
}

/**
 * Tap `letters`, then tap the required candidate, Space, or leave the composition open. A missing
 * candidate fails the step. A `literal` run of characters `typedOffLetters` is typed off the letter layout,
 * and a literal letter in the case it is given. Each tap that types goes through `tap`.
 */
async function compose(
  device: Device,
  name: string,
  result: Record<string, unknown>,
  {
    letters,
    readingStart,
    continuation,
    literal,
    keyMap,
    mappedTap,
    commit,
    position,
    out,
    tap,
  }: {
    letters: string
    readingStart: number | undefined
    continuation: Continuation | undefined
    literal: boolean
    keyMap?: KeyMap | undefined
    mappedTap: Parameters<typeof typeMappedText>[3]
    commit: Commit
    position: number
    out: string
    tap: (label: string, center: [number, number], id?: string) => Promise<void>
  },
): Promise<void> {
  if (literal && keyMap) {
    await typeMappedText(device, keyMap, letters, mappedTap, out)
  } else {
    let afterCapital = false
    for (const key of letters) {
      if (literal && key === ' ') {
        await tapRole(device, 'space', tap)
        await sleep(0.4)
        afterCapital = false
      } else if (literal) {
        await typeLetter(device, key, tap, afterCapital)
        afterCapital = key !== key.toLowerCase()
      } else {
        await tapKey(device, key, tap)
      }
    }
  }
  await device.screenshot(`${out}/${name}-composing${position}`)
  const composing = await evalOnField(PAGE_STATE)
  result[`composing${position}`] = composing
  // The field's text once the letters are in, which the error for a missing candidate names. It tells a
  // letter tap that landed on another key from Gboard changing the composition after the letters.
  const composed = pageText(composing)
  phase(`typed ${letters} (${position}), field ${pyRepr(composed)}`)
  if (commit === 'none') {
    result[`picked${position}`] = 'none'
    await settle(device, name, out, position)
    return
  }
  const wanted = commit === 'space' ? undefined : commit.candidate
  const {keys, ended, split} =
    wanted === undefined
      ? {keys: await gboardKeys(device), ended: undefined, split: undefined}
      : await scanCandidates(
          device,
          wanted,
          composing as PageState,
          readingStart,
          continuation,
        )
  result[`candidates${position}`] = [...keys.keys()]
    .filter((label) => pyLen(label) <= 6 && !isAscii(label))
    .slice(0, 30)
  const candidate = wanted === undefined ? undefined : keys.get(wanted)
  if (candidate) {
    await tap(wanted!, candidate)
    result[`picked${position}`] = wanted
  } else if (wanted !== undefined) {
    if (split) {
      result[`split${position}`] = split
      throw new CompositionSplitError(
        `A second composition started in step ${position} without a recorded end after a page step: candidate ${pyRepr(wanted)} was absent, open reading ${pyRepr(split.reading)}, new update ${pyRepr(split.update)} at offset ${split.offset}`,
        split.events,
      )
    }
    if (ended !== undefined) {
      throw new ConversionRowGoneError(
        `The conversion row is no longer shown in step ${position} for ${pyRepr(wanted)} with ${pyRepr(ended)} in the field`,
      )
    }
    throw new Error(
      `Gboard did not offer the candidate ${pyRepr(wanted)} in step ${position} with ${pyRepr(composed)} composing, candidates ${pyRepr(result[`candidates${position}`])}`,
    )
  } else {
    const nodes = await gboardNodes(device)
    const space = roleKey(nodes, 'space')
    if (!space) {
      throw new Error(
        `no Gboard space key, labels: ${pyRepr(pySorted(nodeKeys(nodes).keys()).slice(0, 80))}`,
      )
    }
    await tap(space.label, space.center, space.id)
    // Paces taps at a typist's speed, as `tapKey` does.
    await sleep(0.4)
    result[`picked${position}`] = 'space'
  }
  await settle(device, name, out, position)
}

/** The text of a `PAGE_STATE` reply, `null` for a reply without one. */
function pageText(state: unknown): string | null {
  return state !== null &&
    typeof state === 'object' &&
    'text' in state &&
    typeof state.text === 'string'
    ? state.text
    : null
}

/** Wait for Gboard to settle after a step's last tap, and save the screen. */
async function settle(
  device: Device,
  name: string,
  out: string,
  position: number,
): Promise<void> {
  // Gboard commits the word and resets its suggestion strip asynchronously, and neither the page nor the
  // accessibility tree signals when it is ready for the next word.
  await sleep(1.5)
  await device.screenshot(`${out}/${name}-after${position}`)
}

/**
 * A Gboard key that plays the same role on every layout, whatever its label says there: the action key's
 * label follows the field's `enterkeyhint`, and the others' the layout's language.
 */
export type KeyRole = 'enter' | 'delete' | 'space'

const ROLE_IDS: Record<KeyRole, string> = {
  enter: 'key_pos_ime_action',
  delete: 'key_pos_del',
  space: 'key_pos_space',
}

/** The Gboard node that plays `role`, by its resource id. */
export function roleKey(
  nodes: PackageNode[],
  role: KeyRole,
): PackageNode | undefined {
  return nodes.find((node) => node.id === ROLE_IDS[role])
}

async function tapRole(
  device: Device,
  role: KeyRole,
  tap: (label: string, center: [number, number], id?: string) => Promise<void>,
): Promise<void> {
  // Waits for a whole layout first, so a dump taken mid-redraw does not read as a missing key.
  await gboardKeys(device)
  const nodes = packageNodes(await device.dumpHierarchy(), GBOARD)
  const key = roleKey(nodes, role)
  if (!key) {
    throw new Error(
      `no Gboard ${role} key, labels: ${pyRepr(
        pySorted(nodes.map((node) => node.label)).slice(0, 80),
      )}`,
    )
  }
  await tap(key.label, key.center, key.id)
  // Paces taps at a typist's speed, as `tapKey` does.
  await sleep(0.4)
}

// `connectJar` supplies the field's text and selection in UTF-16 offsets, or `null` outside the field.
const FIELD_SELECTION = `(window.__thumbjar?.selection() ?? null)`

// The page's `window.__thumbjar.state()`, the field's selection and whether it has focus from one evaluation, so no
// event can land between them. `null` while the page is not connected.
export const FIELD_BOUNDARY = `((window.__thumbjar && {state: window.__thumbjar.state(), selection: ${FIELD_SELECTION}, focused: ${FIELD_FOCUSED}}) ?? null)`

function isAscii(value: string): boolean {
  return /^\p{ASCII}*$/u.test(value)
}
