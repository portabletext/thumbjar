import {EventEmitter} from 'node:events'
import {readFileSync} from 'node:fs'
import {PassThrough} from 'node:stream'
import {vi} from 'vitest'
import {PageExceptionError} from '../../device/cdp.ts'
import {currentSignal} from '../../device/util.ts'
import {
  FIELD_FOCUSED,
  FIELD_RECT,
  PAGE_STATE,
  type FieldRect,
} from '../../gboard/field.ts'
import {packageNodes, parseXml} from '../../gboard/hierarchy.ts'
import {FIELD_BOUNDARY} from '../../gboard/typing.ts'
import {composes} from '../../keyboard.ts'
import {fieldRect, writePreparedGboard} from './prepared-gboard.ts'

// A fake device the real driver runs on: Gboard shows the recorded dumps of its layouts, a tap on a key
// edits the page's field the way Chrome does, Chrome runs in a process whose pid the device shell reports,
// and every `adb` call runs the real `adb` module on a fake process that writes its stdout and its stderr
// apart, so a scripted failure or timeout is the error adb's own would be.
//
// Gboard acts on a key by its resource id, as the real one names its control keys by the same ids in every
// language and labels them in the layout's. The English letters open the symbols with
// `key_pos_switch_to_symbol` (`Symbol keyboard`), closed by `key_pos_back_to_prime` (`Letter keyboard`).
// Japanese QWERTY opens the ASCII alphabet layout with its `key_pos_switch_to_symbol`
// (`アルファベット入力キーボード`), whose `key_pos_switch_hiragana_alphabet` (`数字キーボード`) opens the
// numeric pad. The pad's `key_pos_switch_to_symbol` (`記号キーボード`) opens the rich symbol panel, whose
// `key_pos_back_to_prime` (`文字キーボード`) leads back to the pad, and its
// `key_pos_switch_hiragana_alphabet` (`かな入力キーボード`) leads back to romaji. Japanese letters compose,
// and Space, Enter or the candidate the strip offers commits them. The fake converts no romaji. The
// Japanese layout's `key_pos_qwerty_globe` (`次の言語`) leads to the English letters, and only while the
// strip shows no candidates, which put `疑問符` on that key. The panel's key grid scrolls: its recorded dump
// cuts the last row off at the grid's bottom edge, and a swipe on the grid moves its rows up to that row's
// full height, and shows each key cut to the grid as uiautomator does. The panel has tabs. It opens on 一般
// until a key on it has typed, and on 履歴 after that, as a device run's fail dump shows. 履歴 shows that recorded
// dump, with its keys `@`, `*` and `#`. A tab no dump was recorded of shows no keys. English Space on
// the symbol layout returns Gboard to the letters only once another key typed on that visit to the
// layout: a device run's fail dump after `- ` shows the letters, and the one after `Hello ` shows the
// symbols with Space typed as their first key.
//
// English letters follow Gboard's Shift state, as `en-keyboard.xml` (auto-capitalised at an empty field) shows:
// while Shift is on, the letter keys are labelled with capitals, the Shift key `Shift enabled`, and a letter
// types its capital; while it is off, lowercase letters and `Shift`. With `autoCapitalize`, Shift turns on by
// itself at the start of the field and after a sentence's end and a space. A tap on Shift flips the state
// until the next key that types, after which Gboard decides again.

type Layout = 'letters' | 'symbols' | 'alphabet' | 'numbers' | 'richSymbols'

/**
 * How an adb process answers: what it writes on each stream and its exit code, never until it is sent
 * SIGTERM, or never at all, outliving SIGKILL.
 */
type ProcessAnswer =
  | {stdout: string; stderr: string; code: number}
  | 'hangs'
  | 'outlives SIGKILL'

type FakeInputEvent = {
  type: string
  inputType: string
  data: string
  isComposing?: boolean
}

const device = vi.hoisted(() => {
  const initial = () => ({
    keyboard: 'en-US' as string,
    layout: 'letters' as Layout,
    text: '',
    recordEvents: false,
    snapshot: undefined as
      | (() => {text: string; events: unknown[]})
      | undefined,
    conversionDump: undefined as string | undefined,
    pageState: undefined as unknown,
    pageActions: [] as string[],
    /** The attempt's taps so far when each page action ran, the field's being the first. */
    pageActionTaps: [] as number[],
    pageActionRetries: [] as (boolean | undefined)[],
    pageActionErrors: [] as unknown[],
    beforeinputEvents: undefined as
      | Array<{type: string; inputType: string; data: string}>
      | undefined,
    events: [] as FakeInputEvent[],
    typedOverrides: [] as Array<string | undefined>,
    /** What one key types instead of its own character, by its label, on the attempt at that index. */
    typedByLabel: [] as Array<Record<string, string> | undefined>,
    composeMappedSymbols: false,
    hungProbeLabel: undefined as string | undefined,
    scratchField: undefined as
      | {text: string; composing: string; events: FakeInputEvent[]}
      | undefined,
    rewrittenText: undefined as string | undefined,
    /** The text the page creates in its field each time it loads. */
    pageText: '',
    composing: '',
    focused: true,
    /** The candidate the strip offers once letters are composing, none when `undefined`. */
    candidate: undefined as string | undefined,
    /** Chrome's pid, `0` while it does not run. */
    chromePid: 100,
    /** The pid the next Chrome starts in. */
    nextPid: 101,
    /** Whether `am force-stop` stops Chrome. */
    forceStopStops: true,
    /** Whether the dump right after a layout key's tap is still the previous layout's, once per tap. */
    laggingLayoutDump: false,
    /** Keys after which Gboard returns to the letters by itself, beyond the recorded English Space. */
    returningKeys: [] as string[],
    /** How far the panel's grid is scrolled down, in pixels. Opening the panel scrolls it to the top. */
    panelScroll: 0,
    /** The panel's tab shown, by its label. */
    panelTab: '一般',
    /** Whether a key on the panel has typed, after which the panel opens on 履歴. */
    panelTyped: false,
    /** Whether a key other than Space typed since English Gboard last opened its symbol layout. */
    symbolTyped: false,
    /** Whether Gboard turns Shift on by itself at the start of the field and of a sentence. */
    autoCapitalize: false,
    /** The Shift state a tap on Shift set, until the next key that types, `undefined` when Gboard decides. */
    shiftTapped: undefined as boolean | undefined,
    /** Whether the dump right after a tap still shows the letters' case from before it, once per tap. */
    laggingShiftDump: false,
    /** The Shift state the next dump shows instead of the current one, `undefined` when it is not lagging. */
    staleShift: undefined as boolean | undefined,
    /** The layout the next dump shows instead of the current one, `undefined` when it is not lagging. */
    staleLayout: undefined as Layout | undefined,
    attempt: 0,
    /** Whether Chrome opened and the page's first field read, which starts the attempt, is yet to come. */
    opened: false,
    /** The page's measure of its field, `fieldRect` unless a test sets another. */
    fieldRect: undefined as FieldRect | undefined,
    taps: 0,
    /** The tap of each attempt, the field's being the first, that the device rejects. */
    rejectedTaps: [] as Array<number | undefined>,
    /** Whether a rejected tap still reaches Gboard. */
    rejectedTapLands: false,
    /** What a rejected tap rejects with, `injected tap <n> was rejected` unless set. */
    rejectedTapError: undefined as unknown,
    /** The tap of each attempt that reaches Gboard and is never answered. */
    hungTaps: [] as Array<number | undefined>,
    /** The tap of each attempt after which the field loses focus. */
    blurringTaps: [] as Array<number | undefined>,
    /** The read of the page's state, counting from 1, from which on every read of each attempt fails. */
    lostReads: [] as Array<number | undefined>,
    /** The read of the page's state, counting from 1, from which on no read of each attempt answers. */
    hungReads: [] as Array<number | undefined>,
    /** The read of the page's state of each attempt, counting from 1, that throws an exception in the page. */
    pageExceptionReads: [] as Array<number | undefined>,
    /** The tap of each attempt after which no accessibility dump answers, the failure dump's included. */
    hungDumpsAfterTap: [] as Array<number | undefined>,
    /** The accessibility dump of each attempt, counting from 1, from which on every dump rejects. */
    rejectedDumpsFrom: [] as Array<number | undefined>,
    dumps: 0,
    /** What uiautomator2's `info` rejects with while it is not ready, once per entry. */
    infoErrors: [] as unknown[],
    /** What the page's readiness check over CDP rejects with while it is not ready, once per entry. */
    pageLoadErrors: [] as unknown[],
    reads: 0,
    /**
     * Answers for the `adb` calls whose arguments match, each used once, in order. `device` leaves the call
     * to the fake device.
     */
    adbAnswers: [] as Array<{match: RegExp; answer: ProcessAnswer | 'device'}>,
    getState: {stdout: 'device\n', stderr: '', code: 0} as ProcessAnswer,
    /**
     * The attempts, Chrome's starts and stops, its pid reads, `adb get-state`, every scripted `adb` call and
     * every tap, in order.
     */
    calls: [] as string[],
    /** Each page evaluation of the attempt once the field is focused: `focused`, `boundary` or `state`. */
    evaluations: [] as string[],
    /**
     * What the page answers for its caret, `READ_CARET`, and the Chrome hierarchy the caret tap maps it
     * through. A read of the caret with no answer set fails, so a test that taps the caret says what the page
     * holds.
     */
    caret: undefined as unknown,
    caretDump: '',
    /** The bridge's count of trusted touch ends in the field. */
    touchEnds: 0,
    /** Each `clickOnce`, the caret tap's, at its point, and whether its touch ends in the field. */
    caretTaps: [] as string[],
    caretTapArrives: true,
    /** The caret the next boundaries report after a caret tap, as a tap that moved it would. */
    caretTapMoves: undefined as number | undefined,
    /**
     * What the page answers for a grapheme it is asked to read, the Chrome hierarchy a tap or long press maps
     * it through, and each touch on a grapheme: `tap at x,y` or `hold at x,y for ms`.
     */
    glyph: undefined as unknown,
    glyphTouches: [] as string[],
    onPageTap: undefined as (() => void) | undefined,
    /** How a touch on a grapheme ends on the page: a `pointerup`, a `pointercancel`, or not at all. */
    glyphEnd: 'end' as 'end' | 'cancel' | 'none',
    /** The bridge's count of trusted touch cancels, and its latest settle mark, each settled at once. */
    touchCancels: 0,
    touchesSettled: 0,
    /** The selection the boundaries report after a touch on a grapheme, as Chrome's would. */
    glyphSelection: undefined as {anchor: number; focus: number} | undefined,
  })
  return Object.assign(initial(), {
    reset() {
      Object.assign(this, initial())
    },
  })
})

const fixture = (name: string) =>
  readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const dumps = {
  'en-US': {
    letters: fixture('en-keyboard.xml'),
    symbols: fixture('en-symbols.xml'),
  },
  'ja-JP': {
    letters: fixture('ja-keyboard.xml'),
    alphabet: fixture('ja-alphabet.xml'),
    numbers: fixture('ja-numbers.xml'),
    richSymbols: fixture('ja-rich-symbols.xml'),
    richSymbolsHistory: fixture('ja-rich-symbols-history.xml'),
  },
}
const kanaStrip = fixture('ja-strip-kana.xml')
const kanjiStrip = fixture('ja-strip-kanji.xml')

const GBOARD = 'com.google.android.inputmethod.latin'

/** The layout a tap on each layout key opens, by the key's resource id and the layout it is on. */
const LAYOUT_KEYS: Record<
  'en-US' | 'ja-JP',
  Partial<Record<Layout, Record<string, Layout>>>
> = {
  'en-US': {
    letters: {key_pos_switch_to_symbol: 'symbols'},
    symbols: {key_pos_back_to_prime: 'letters'},
  },
  'ja-JP': {
    letters: {key_pos_switch_to_symbol: 'alphabet'},
    alphabet: {key_pos_switch_hiragana_alphabet: 'numbers'},
    numbers: {
      key_pos_switch_to_symbol: 'richSymbols',
      key_pos_switch_hiragana_alphabet: 'letters',
    },
    richSymbols: {key_pos_back_to_prime: 'numbers'},
  },
}

/** The language a tap on each language key opens, on its letters, by the key's resource id. */
const LANGUAGE_KEYS: Record<string, 'en-US' | 'ja-JP'> = {
  key_pos_qwerty_globe: 'en-US',
}

/** What a tap on a key types, for a key not labelled with what it types. */
const TYPED: Record<string, string> = {
  'Dash': '-',
  'Left parenthesis': '(',
  'Right parenthesis': ')',
  'Exclamation': '!',
  'Apostrophe': "'",
  'ダッシュ': '-',
  '右かっこ': ')',
  '節記号': '§',
}

vi.mock(import('node:child_process'), async (importOriginal) => ({
  ...(await importOriginal()),
  spawn: ((_file: string, args: string[]) => {
    const answer = adbAnswer(args)
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      pid: 4343,
      stdout,
      stderr,
      kill: () => {
        if (answer === 'hangs') {
          setImmediate(() => child.emit('close', null))
        }
        return true
      },
    })
    if (typeof answer === 'object') {
      stdout.end(answer.stdout)
      stderr.end(answer.stderr)
      // A process closes once its streams delivered what it wrote.
      setImmediate(() => child.emit('close', answer.code))
    }
    return child
  }) as never,
}))

vi.mock(import('../../device/cdp.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  targets: () => Promise.resolve([]),
  cdpEval: (expression: string, retry?: boolean) => {
    if (expression.startsWith('(window.__thumbjar?.action(')) {
      device.pageActionRetries.push(retry)
    }
    try {
      const reply = pageReply(expression)
      return reply === HANGS ? untilAborted() : Promise.resolve(reply)
    } catch (error) {
      return Promise.reject(error)
    }
  },
}))

vi.mock(import('../../device/u2.ts'), async (importOriginal) => {
  const connected = {
    waitTimeout: 20,
    info: () => {
      const error = device.infoErrors.shift()
      if (error !== undefined) {
        device.calls.push('uiautomator2 info rejected')
        return Promise.reject(error)
      }
      return Promise.resolve({productName: 'fake'})
    },
    windowSize: () => Promise.resolve<[number, number]>([1080, 2400]),
    appCurrent: () =>
      Promise.resolve({
        package: 'com.android.chrome',
        activity: 'Main',
        pid: device.chromePid,
      }),
    screenshot: async () => {},
    dumpHierarchy: () => {
      if (device.conversionDump && device.composing) {
        return Promise.resolve(device.conversionDump)
      }
      // The field tap dumps the hierarchy for the web view before it measures the page, which starts the
      // attempt. That dump is no part of the attempt's count, nor does the device reject it.
      const counted = !device.opened
      if (counted) {
        device.dumps += 1
      }
      const rejectedFrom = device.rejectedDumpsFrom[device.attempt - 1]
      if (
        counted &&
        rejectedFrom !== undefined &&
        device.dumps >= rejectedFrom
      ) {
        return Promise.reject(new Error('injected dump was rejected'))
      }
      const after = device.hungDumpsAfterTap[device.attempt - 1]
      const dump =
        after !== undefined && device.taps >= after
          ? untilAborted()
          : Promise.resolve(
              currentDump(
                device.staleLayout ?? device.layout,
                device.staleShift ?? shifted(),
              ),
            )
      device.staleLayout = undefined
      device.staleShift = undefined
      // Chrome's hierarchy for a touch on the page, between the page's read of its target and the touch.
      return device.caretDump !== '' &&
        ((device.calls.at(-1) === 'read caret' &&
          device.caretTaps.length === 0) ||
          (device.calls.at(-1) === 'read glyph' &&
            device.glyphTouches.length === 0))
        ? Promise.resolve(device.caretDump)
        : dump
    },
    click: (xCoordinate: number, yCoordinate: number) => {
      device.taps += 1
      const tap = device.taps
      const rejected = device.rejectedTaps[device.attempt - 1] === tap
      const hung =
        device.hungTaps[device.attempt - 1] === tap ||
        (device.scratchField !== undefined &&
          device.hungProbeLabel === keyLabel(xCoordinate, yCoordinate))
      device.calls.push(
        `tap ${keyLabel(xCoordinate, yCoordinate)}${rejected ? ' rejected' : ''}${hung ? ' never answered' : ''}`,
      )
      if (!rejected || device.rejectedTapLands) {
        const before = shifted()
        press(xCoordinate, yCoordinate)
        device.staleShift = device.laggingShiftDump ? before : undefined
      }
      if (device.blurringTaps[device.attempt - 1] === tap) {
        device.focused = false
      }
      if (hung) {
        return untilAborted()
      }
      return rejected
        ? Promise.reject(
            device.rejectedTapError ??
              new Error(`injected tap ${tap} was rejected`),
          )
        : Promise.resolve()
    },
    holdOnce: (xCoordinate: number, yCoordinate: number, ms: number) => {
      device.glyphTouches.push(
        `hold at ${xCoordinate},${yCoordinate} for ${ms}`,
      )
      device.calls.push(`hold at ${xCoordinate},${yCoordinate}`)
      endGlyphTouch()
      return Promise.resolve()
    },
    clickOnce: (xCoordinate: number, yCoordinate: number) => {
      if (device.glyph !== undefined) {
        device.glyphTouches.push(`tap at ${xCoordinate},${yCoordinate}`)
        device.calls.push(`tap at ${xCoordinate},${yCoordinate}`)
        if (device.onPageTap) {
          device.onPageTap()
        } else {
          endGlyphTouch()
        }
        return Promise.resolve()
      }
      device.caretTaps.push(`${xCoordinate},${yCoordinate}`)
      device.calls.push(`tap caret at ${xCoordinate},${yCoordinate}`)
      if (device.caretTapArrives) {
        device.touchEnds += 1
      }
      return Promise.resolve()
    },
    swipe: (fromX: number, fromY: number, toX: number, toY: number) => {
      swipe(fromX, fromY, toX, toY)
      return Promise.resolve()
    },
    close: async () => {},
    find: () => ({
      exists: () => Promise.resolve(false),
      click: async () => {},
      getText: () => Promise.resolve(''),
    }),
  }
  return {
    ...(await importOriginal()),
    Device: {connect: () => Promise.resolve(connected)} as never,
  }
})

/** How the adb process for `args` answers. */
function adbAnswer(args: string[]): ProcessAnswer {
  const command = args.join(' ')
  const call = callName(args)
  if (command === 'get-state') {
    device.calls.push('get-state')
    return device.getState
  }
  const scripted = device.adbAnswers.findIndex(({match}) => match.test(command))
  const answer =
    scripted === -1
      ? 'device'
      : device.adbAnswers.splice(scripted, 1)[0]!.answer
  if (call !== command || answer !== 'device') {
    device.calls.push(call)
  }
  return answer === 'device' ? deviceAnswer(args) : answer
}

/** How the fake device answers `args`, and what the call does to it. */
function deviceAnswer(args: string[]): ProcessAnswer {
  const command = args.join(' ')
  const call = callName(args)
  const output = (stdout: string) => ({stdout, stderr: '', code: 0})
  if (args.includes('input_method')) {
    const japanese = composes(device.keyboard)
    const hash = japanese ? 2 : 1
    return output(`mInputShown=true
mCurrentSubtype=android.view.inputmethod.InputMethodSubtype@${hash}
mSubtypeLanguageTag=${device.keyboard} mSubtypeHashCode=${hash}`)
  }
  if (call === 'pidof chrome') {
    const pids = device.chromePid === 0 ? '' : `${device.chromePid}\n`
    if (command.includes('echo')) {
      // The device shell runs the whole command. `pidof` exits 1 when no process matches.
      return output(`${pids}pidof exit ${device.chromePid === 0 ? 1 : 0}\n`)
    }
    return {stdout: pids, stderr: '', code: device.chromePid === 0 ? 1 : 0}
  }
  if (call === 'force-stop chrome' && device.forceStopStops) {
    device.chromePid = 0
  }
  if (call === 'open chrome') {
    device.opened = true
    // The page creates its field's text each time it loads.
    device.text = device.pageText
    device.composing = ''
    device.shiftTapped = undefined
    device.events = []
    device.focused = true
    if (device.chromePid === 0) {
      device.chromePid = device.nextPid
      device.nextPid += 1
    }
  }
  return output('')
}

/** A short name for the adb calls the tests follow, the arguments themselves for any other. */
function callName(args: string[]): string {
  const command = args.join(' ')
  if (args[0] === 'shell' && command.includes('pidof com.android.chrome')) {
    return 'pidof chrome'
  }
  if (command === 'shell am force-stop com.android.chrome') {
    return 'force-stop chrome'
  }
  if (args[0] === 'shell' && args[1]?.startsWith('am start')) {
    return 'open chrome'
  }
  return command
}

function currentDump(
  layout: Layout = device.layout,
  shift: boolean = shifted(),
): string {
  if (!composes(device.keyboard)) {
    return layout === 'symbols' ? dumps['en-US'].symbols : englishLetters(shift)
  }
  if (layout === 'letters' || layout === 'symbols') {
    if (device.composing === '') {
      return dumps['ja-JP'].letters
    }
    return device.candidate === undefined ? kanaStrip : kanjiStrip
  }
  if (layout !== 'richSymbols') {
    return dumps['ja-JP'][layout]
  }
  if (device.panelTab === '履歴') {
    return dumps['ja-JP'].richSymbolsHistory
  }
  return device.panelTab === '一般'
    ? scrolledPanel()
    : emptyTab(device.panelTab)
}

/**
 * Whether Gboard's Shift is on: as a tap on Shift set it, or with `autoCapitalize` at the start of the field
 * and after a sentence's end and a space.
 */
function shifted(): boolean {
  return (
    device.shiftTapped ??
    (device.autoCapitalize &&
      /(^|[.!?] +)$/.test(device.text + device.composing))
  )
}

/** The English letters with capitals and `Shift enabled` while `shift` is on, lowercase and `Shift` while off. */
function englishLetters(shift: boolean): string {
  if (shift) {
    return dumps['en-US'].letters
  }
  return dumps['en-US'].letters
    .replace(
      /content-desc="([A-Z])"/g,
      (_tag, letter: string) => `content-desc="${letter.toLowerCase()}"`,
    )
    .replace('content-desc="Shift enabled"', 'content-desc="Shift"')
}

/** The panel's tabs, as its recorded dumps label them. */
const PANEL_TABS = ['履歴', '一般', '括弧', '矢印', '数学', '数字', '図形']

/** The panel on a tab no dump was recorded of: `tab` selected and no key in its grid. */
function emptyTab(tab: string): string {
  return dumps['ja-JP'].richSymbols.replace(/<node [^>]*>/g, (tag) => {
    const label = /content-desc="([^"]*)"/.exec(tag)?.[1] ?? ''
    if (PANEL_TABS.includes(label)) {
      return tag.replace(
        /selected="[^"]*"/,
        `selected="${label === tab ? 'true' : 'false'}"`,
      )
    }
    const [left, top, right, bottom] = (
      /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag) ?? []
    )
      .slice(1)
      .map(Number) as [number, number, number, number]
    return left !== 0 || right !== 1080
      ? top >= PANEL.top && bottom <= PANEL.bottom
        ? tag.replace(`package="${GBOARD}"`, 'package="scrolled.out"')
        : tag
      : tag
  })
}

/** The panel's grid, its recorded rows' height, and how far it scrolls. */
const PANEL = {top: 1308, bottom: 2136, row: 118, rows: 8}

/**
 * The panel's dump with its grid scrolled down by `panelScroll`: each node inside the grid moves up, its
 * recorded bottom row at its full height, cut to the grid. A node out of the grid has no bounds on screen,
 * so it leaves Gboard's package, as uiautomator leaves it out of a dump.
 */
function scrolledPanel(): string {
  return dumps['ja-JP'].richSymbols.replace(
    /<node [^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"[^>]*>/g,
    (tag, ...coordinates: string[]) => {
      const [left, top, right, bottom] = coordinates
        .slice(0, 4)
        .map(Number) as [number, number, number, number]
      if (
        (left === 0 && right === 1080) ||
        top < PANEL.top ||
        bottom > PANEL.bottom
      ) {
        return tag
      }
      const full = top + PANEL.row > PANEL.bottom ? top + PANEL.row : bottom
      const shownTop = Math.max(PANEL.top, top - device.panelScroll)
      const shownBottom = Math.min(PANEL.bottom, full - device.panelScroll)
      if (shownBottom <= shownTop) {
        return tag
          .replace(`package="${GBOARD}"`, 'package="scrolled.out"')
          .replace(/bounds="[^"]*"/, 'bounds="[0,0][0,0]"')
      }
      return tag.replace(
        /bounds="[^"]*"/,
        `bounds="[${left},${shownTop}][${right},${shownBottom}]"`,
      )
    },
  )
}

/** A swipe on the panel's grid scrolls it by the distance the finger moved, within its rows. */
function swipe(fromX: number, fromY: number, toX: number, toY: number): void {
  device.calls.push(`swipe ${toY < fromY ? 'up' : 'down'}`)
  if (
    !composes(device.keyboard) ||
    device.layout !== 'richSymbols' ||
    fromY < PANEL.top ||
    fromY >= PANEL.bottom ||
    fromX !== toX ||
    device.panelTab !== '一般'
  ) {
    return
  }
  const most = PANEL.rows * PANEL.row - (PANEL.bottom - PANEL.top)
  device.panelScroll = Math.min(
    most,
    Math.max(0, device.panelScroll + fromY - toY),
  )
}

/** The device hits the key whose bounds contain a tap, so a tap off a key's center still lands on a key. */
function keyAt(xCoordinate: number, yCoordinate: number) {
  const nodes = packageNodes(currentDump(), GBOARD)
  const centered = nodes.find(
    (node) => node.center[0] === xCoordinate && node.center[1] === yCoordinate,
  )
  if (centered !== undefined) {
    return centered
  }
  const hit = parseXml(currentDump()).find((node) => {
    const [left, top, right, bottom] = (node.attrs.bounds ?? '')
      .split(/\D+/)
      .filter(Boolean)
      .map(Number) as [number, number, number, number]
    return (
      node.attrs.package === GBOARD &&
      Boolean(node.attrs['content-desc'] || node.attrs.text) &&
      xCoordinate >= left &&
      xCoordinate < right &&
      yCoordinate >= top &&
      yCoordinate < bottom
    )
  })
  return nodes.find(
    (node) =>
      node.label === (hit?.attrs['content-desc'] || hit?.attrs.text) &&
      node.id ===
        (hit?.attrs['resource-id'] ?? '').replace(`${GBOARD}:id/`, ''),
  )
}

/** The label of the key at `xCoordinate`, `yCoordinate`, `field` for the page's field. */
function keyLabel(xCoordinate: number, yCoordinate: number): string {
  if (xCoordinate === fieldRect.x && yCoordinate === 275 + fieldRect.y) {
    return 'field'
  }
  return (
    keyAt(xCoordinate, yCoordinate)?.label ?? `${xCoordinate},${yCoordinate}`
  )
}

function press(xCoordinate: number, yCoordinate: number): void {
  const key = keyAt(xCoordinate, yCoordinate)
  if (key === undefined) {
    return
  }
  if (key.id === 'key_pos_shift') {
    if (!composes(device.keyboard)) {
      device.shiftTapped = !shifted()
    }
    return
  }
  // The language key holds `疑問符` while the strip shows candidates, and types it.
  const language = device.composing === '' ? LANGUAGE_KEYS[key.id] : undefined
  const opened =
    LAYOUT_KEYS[composes(device.keyboard) ? 'ja-JP' : 'en-US'][device.layout]?.[
      key.id
    ]
  if (language === undefined && opened === undefined) {
    // Any key that types ends a tapped Shift, and Gboard decides again.
    device.shiftTapped = undefined
  }
  if (language !== undefined) {
    device.keyboard = language
    device.layout = 'letters'
    return
  }
  if (opened !== undefined) {
    device.staleLayout = device.laggingLayoutDump ? device.layout : undefined
    device.layout = opened
    device.symbolTyped = false
    device.panelScroll = 0
    device.panelTab = device.panelTyped ? '履歴' : '一般'
    return
  }
  if (device.layout === 'richSymbols' && PANEL_TABS.includes(key.label)) {
    device.panelTab = key.label
    device.panelScroll = 0
    return
  }
  if (key.id === 'key_pos_del') {
    if (device.composing === '') {
      device.text = device.text.slice(0, -1)
    } else {
      device.composing = device.composing.slice(0, -1)
    }
    return
  }
  if (key.id === 'key_pos_ime_action' || key.id === 'key_pos_space') {
    const separator = key.id === 'key_pos_space' ? ' ' : '\n'
    device.events.push({
      type: 'beforeinput',
      inputType: 'insertText',
      data: separator,
      isComposing: false,
    })
    device.text += device.composing === '' ? separator : device.composing
    device.composing = ''
    if (
      key.id === 'key_pos_space' &&
      !composes(device.keyboard) &&
      device.layout === 'symbols' &&
      device.symbolTyped
    ) {
      // English Gboard leaves the symbol layout for the letters after Space once another key typed there.
      device.staleLayout = device.laggingLayoutDump ? device.layout : undefined
      device.layout = 'letters'
    }
    return
  }
  if (device.composing !== '' && key.label === device.candidate) {
    device.text += device.candidate
    device.composing = ''
    return
  }
  const typed =
    device.typedOverrides[device.attempt - 1] ??
    device.typedByLabel[device.attempt - 1]?.[key.label] ??
    TYPED[key.label] ??
    (key.label.length === 1 ? key.label : '')
  if (device.composeMappedSymbols && device.layout === 'richSymbols') {
    device.composing += typed
    device.events.push({
      type: 'beforeinput',
      inputType: 'insertCompositionText',
      data: device.composing,
      isComposing: true,
    })
    return
  }
  device.events.push({
    type: 'beforeinput',
    inputType: 'insertText',
    data: typed,
    isComposing: false,
  })
  if (composes(device.keyboard) && device.layout === 'letters') {
    device.composing += typed.toLowerCase()
    return
  }
  device.text += typed
  if (device.layout === 'symbols') {
    device.symbolTyped = true
  }
  if (device.layout === 'richSymbols') {
    device.panelTyped = true
  }
  if (device.returningKeys.includes(key.label)) {
    device.layout = 'letters'
  }
}

const HANGS = Symbol('hangs')

/** A device call that never answers, and rejects with the attempt's abort reason as the real ones do. */
function untilAborted(): Promise<never> {
  const signal = currentSignal()
  return new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    })
  })
}

function pageReply(expression: string): unknown {
  if (expression.includes("document.createElement('iframe')")) {
    const {text, composing, events} = device
    device.scratchField = {text, composing, events}
    device.calls.push('probe field')
    device.text = ''
    device.composing = ''
    device.events = []
    return undefined
  }
  if (expression.includes('thumbjar-key-discovery')) {
    if (expression.includes('getBoundingClientRect()')) {
      return fieldRect
    }
    if (expression.includes('.remove()')) {
      Object.assign(device, device.scratchField)
      device.scratchField = undefined
    } else if (expression.includes("value = ''")) {
      device.text = ''
      device.composing = ''
    } else if (expression.endsWith('.value')) {
      return device.text + device.composing
    }
    return undefined
  }

  if (
    expression.includes("events.filter(event => event.type === 'beforeinput')")
  ) {
    return {
      text: device.rewrittenText ?? device.text + device.composing,
      keydowns: [],
      events: device.recordEvents
        ? device.events
            .filter((event) => event.type === 'beforeinput')
            .map(({inputType, data}) => ({inputType, data}))
        : [],
    }
  }

  if (expression === 'document.readyState') {
    const error = device.pageLoadErrors.shift()
    if (error !== undefined) {
      device.calls.push('page readiness rejected')
      throw error
    }
    return 'complete'
  }
  if (expression === 'typeof window.__thumbjar') {
    return 'object'
  }
  if (
    expression.includes('function readTarget') &&
    expression.endsWith('(null)')
  ) {
    if (device.caret === undefined) {
      throw new Error('the test set no `caret` for the page to answer')
    }
    device.calls.push('read caret')
    return device.caret
  }
  if (expression === '(window.__thumbjar?.touchEnds() ?? null)') {
    return device.touchEnds
  }
  if (
    expression.includes('function readTarget') &&
    !expression.endsWith('(null)')
  ) {
    if (device.glyph === undefined) {
      throw new Error('the test set no `glyph` for the page to answer')
    }
    device.calls.push('read glyph')
    return typeof device.glyph === 'object' &&
      device.glyph !== null &&
      'glyph' in device.glyph
      ? {
          ...device.glyph,
          touches: {
            ends: device.touchEnds,
            cancels: device.touchCancels,
            settled: device.touchesSettled,
          },
        }
      : device.glyph
  }
  if (expression === '(window.__thumbjar?.pageArrival() ?? null)') {
    return device.glyphTouches.length > 0
  }
  if (expression === '(window.__thumbjar?.settle() ?? null)') {
    // The fake page renders its quiet frames at once after each mark.
    device.touchesSettled += 1
    return device.touchesSettled
  }
  if (
    expression.startsWith('(window.__thumbjar === undefined ? null : {ends:')
  ) {
    return {
      ends: device.touchEnds,
      cancels: device.touchCancels,
      settled: device.touchesSettled,
    }
  }
  if (expression === 'location.href') {
    return 'http://localhost:8765/editor.html'
  }
  if (expression === FIELD_RECT) {
    device.opened = false
    device.attempt += 1
    device.taps = 0
    device.reads = 0
    device.dumps = 0
    device.evaluations = []
    device.calls.push(`attempt ${device.attempt}`)
    return device.fieldRect ?? fieldRect
  }
  if (expression.startsWith('(window.__thumbjar?.action(')) {
    device.pageActions.push(expression)
    device.pageActionTaps.push(device.taps)
    const error = device.pageActionErrors.shift()
    if (error !== undefined) {
      throw error
    }
    // The page's own `load` action replaces the field's text, leaving the caret at its end.
    const load =
      /^\(window\.__thumbjar\?\.action\("load", (.*)\) \?\? null\)$/.exec(
        expression,
      )
    if (load !== null) {
      device.text = JSON.parse(load[1]!) as string
      device.composing = ''
    }
    return undefined
  }
  if (expression === FIELD_FOCUSED) {
    device.evaluations.push('focused')
    return device.focused
  }
  if (expression === FIELD_BOUNDARY || expression === PAGE_STATE) {
    device.evaluations.push(expression === PAGE_STATE ? 'state' : 'boundary')
    device.reads += 1
    const hungFrom = device.hungReads[device.attempt - 1]
    if (hungFrom !== undefined && device.reads >= hungFrom) {
      return HANGS
    }
    if (device.pageExceptionReads[device.attempt - 1] === device.reads) {
      throw new PageExceptionError(
        'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed',
      )
    }
    const lostFrom = device.lostReads[device.attempt - 1]
    if (lostFrom !== undefined && device.reads >= lostFrom) {
      throw new Error(`read ${device.reads} of the page failed`)
    }
    const snapshot = device.snapshot?.()
    const text =
      snapshot?.text ?? device.rewrittenText ?? device.text + device.composing
    const state = snapshot ?? {
      text,
      ...(device.pageState === undefined ? {} : {state: device.pageState}),
      events: device.recordEvents
        ? device.events.length > 0
          ? (device.beforeinputEvents ?? device.events)
          : []
        : [],
    }
    if (expression === PAGE_STATE) {
      return state
    }
    const caret =
      device.caretTaps.length > 0 && device.caretTapMoves !== undefined
        ? device.caretTapMoves
        : text.length
    const selection =
      device.glyphTouches.length > 0 && device.glyphSelection !== undefined
        ? {text, ...device.glyphSelection}
        : {text, anchor: caret, focus: caret}
    // Only an evaluation that reads the active element can answer whether the field has focus.
    return expression.includes('document.activeElement')
      ? {state, selection, focused: device.focused}
      : {state, selection}
  }
  return undefined
}

/** End a touch on a grapheme the way `device.glyphEnd` says. */
function endGlyphTouch() {
  if (device.glyphEnd === 'none') {
    return
  }
  if (device.glyphEnd === 'end') {
    device.touchEnds += 1
  } else {
    device.touchCancels += 1
  }
}

declare global {
  /** The fake device. Each test resets it and sets it up before it calls the driver. */
  var gboardDevice: typeof device
}
globalThis.gboardDevice = device
writePreparedGboard()
