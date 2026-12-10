#!/usr/bin/env node
// Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge.
//
// Reads every leg of a run, downloaded side by side, and prints one row per leg about the failure run 3 is
// after: the page gets the whole tap and the field does not focus.
//
// Four kinds, in the order a leg is tested against them:
//
// - `skipped-down`: backboardd's "didn't see a previous touch down or range-in event for pathIndex:N;
//   skipping event" falls inside the first tap's own span. Run 1 found that line on every leg the touch
//   was taken away from and on none of the others, so a leg carrying it failed below Safari and the page's
//   own reading says nothing about why.
// - `ignored`: the page recorded a whole tap, a down and an up, no cancel, and the field did not focus.
// - `none`: the field focused.
// - `other`: anything else, such as a leg whose page recorded no tap at all.
//
// The rest of each row is what the page and the device log say around that tap, which is what tells an
// `ignored` leg from a leg that did the same thing and focused:
//
// - `hasFocus` and `visibility`, what the page said about itself at the checkpoint before the tap.
// - `atPoint`, whether the field is the element the page finds at the point the arm taps. The trace
//   converts that point out of device points through the field's own rect (src/ios/diagnose.ts), so a
//   `no` means something in the page is over the field where the touch lands.
// - `throttle`, the state the page's own WebContent process was last put into before the tap, and how long
//   before. The process is the one the native hierarchy names in its TabDocument, `WebViewProcessID=N`,
//   and the state is ProcessThrottler's, from MobileSafari's own log. Run 2 found a WebContent process
//   suspended 2.9 s before an `ignored` leg's tap without checking what the passing legs did.
// - `webkit`, the WebKit channels' log lines inside the tap's span, which is where WebKit says what it
//   made of the touch: `Single tap identified`, `Trigger click`, `commit potential tap`.
//
// Run 3 found the tip, so each row also carries what TipKit and the popover dismiss did around the tap:
//
// - `tip`, when Safari's TipForMoreButton tip appeared and when TipKit recorded it closed, both in
//   seconds from the first tap, with the reason it closed with, and `after tap`: the same close counted
//   from the nearest tap at or before it, which on a leg that fell back to the native click is that
//   later tap. The reason says who closed it, and over runs 2 and 3 it says so without exception:
//   `userClosed` is the driver's own `dismissTips` click 0.1 to 0.6 s earlier, on all 20 legs that got
//   to the keyboard, and `displayCountExceeded` is the tip timing itself out, on all 18 that did not.
//   So neither column separates a failing leg from a passing one; what they show is when the tip left,
//   which for a `no-tip` leg should be before the tap, and `none` for a leg whose tip never appeared.
// - `dismiss`, how long after WebKit's "Trigger click" Safari logged its scene orientation going
//   `( Pu Ll Lr ) -> ( Pu )`, which run 3 read as the popover dismiss. This column does separate the
//   kinds in run 3, 0.01 to 0.08 s on every failing leg against 9.75 s or more on every passing one, but
//   the two "Trigger click" lines it measures between are not the same event: on a passing leg the first
//   one after the tap is that tap's, and on a failing leg it is the fallback click 20 s later. The line
//   also fires when the keyboard comes up, which is what a passing leg's gap is measuring.
//
// A leg from an earlier run has none of the fields that run added, and reads `?` in their columns rather
// than as a leg that answered.
//
// Usage: node diag/ignored.mjs <directory of leg directories> [window in milliseconds, 400 by default]

import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {checkpoints, deviceLog, pageEvents, taps, timeline} from './read.mjs'

const root = process.argv[2]
const window = Number(process.argv[3] ?? 400)
if (root === undefined) {
  process.stderr.write(
    'Usage: node diag/ignored.mjs <directory of leg directories> [window in milliseconds]\n',
  )
  process.exit(2)
}
if (!Number.isFinite(window) || window <= 0) {
  process.stderr.write(`Not a window in milliseconds: ${process.argv[3]}\n`)
  process.exit(2)
}

/** backboardd's line for a touch whose own down it never saw, which run 1 found on every cancelled leg. */
const SKIP_LINE = "didn't see a previous touch down or range-in event"

/** Safari's own tip, the one on screen before the first tap in every leg of runs 2 and 3. */
const TIP = 'TipForMoreButton'

/**
 * Safari's scene orientation going back to portrait alone, which it logs as a popover closes: run 3 found
 * this line and `Started deferring input view updates` together right before every tip close.
 */
const POPOVER_DISMISS =
  'Scene updated orientation preferences: ( Pu Ll Lr ) -> ( Pu )'

/** WebKit's line for a tap it decided is a click rather than a zoom, which the dismiss is measured from. */
const TRIGGER_CLICK = 'Trigger click'

/**
 * What TipKit said about Safari's tip, in seconds from the tap: when the tip appeared, when TipKit
 * recorded it closed and the reason it recorded.
 *
 * `invalidationReason` is TipKit's own word for why the tip went: `userClosed` for a close the user made,
 * `displayCountExceeded` for the tip giving up on its own. Run 3 found both on failing legs, so the
 * reason is reported rather than filtered on; the time is what separates them.
 */
function tipTimes(log, sent, tap) {
  if (log === null || tap === undefined) {
    return null
  }
  const lines = log.filter((entry) => entry.line.includes(TIP))
  const at = (found) =>
    found === undefined ? null : (found.at - tap.startedAt) / 1000
  const closed = lines.find((entry) =>
    /status did change to: invalidated/.test(entry.line),
  )
  const reason =
    closed === undefined
      ? null
      : (/invalidationReason: (\w+)/.exec(closed.line)?.[1] ?? 'unnamed')
  // The tap the close is read against: the last one sent at or before it, which on a leg whose first tap
  // brought no keyboard is the fallback native click about 20 seconds later, not the first tap.
  const nearest =
    closed === undefined
      ? undefined
      : [...sent].reverse().find((each) => each.startedAt <= closed.at)
  return {
    appeared: at(lines.find((entry) => entry.line.includes('viewDidAppear'))),
    closed: at(closed),
    afterTap:
      closed === undefined || nearest === undefined
        ? null
        : (closed.at - nearest.startedAt) / 1000,
    reason,
    // A leg whose tip never appeared at all, which is what the `no-tip` arm's intervention should leave.
    seen: lines.some((entry) => entry.line.includes('viewDidAppear')),
  }
}

/**
 * The gap from WebKit's "Trigger click" to Safari's popover dismiss, in seconds, for the first of each
 * after the tap. `null` when the log holds no such pair after it, which a leg whose touch never reached
 * WebKit leaves.
 */
function dismissGap(log, tap) {
  if (log === null || tap === undefined) {
    return null
  }
  const first = (text) =>
    log.find((entry) => entry.at >= tap.startedAt && entry.line.includes(text))
  const click = first(TRIGGER_CLICK)
  const dismiss = first(POPOVER_DISMISS)
  return click === undefined || dismiss === undefined
    ? null
    : (dismiss.at - click.at) / 1000
}

/** A number of seconds as a cell, signed so a time before the tap reads as one. */
const seconds = (value) =>
  value === null || value === undefined
    ? '?'
    : `${value >= 0 ? '+' : ''}${value.toFixed(2)}`

/**
 * The WebKit log channels worth reading in the tap's span: the three that carry what WebKit made of a
 * touch on an editable element. Every line on them is a `RELEASE_LOG`, which is on in a shipped build
 * whatever the logging defaults say, so the `webkit` column is filled whether or not a run managed to
 * turn any channel up (see the run's report on `WebKit2Logging`).
 */
const WEBKIT_CHANNELS = ['ViewGestures', 'TextInput', 'TextInteraction']

/** The pattern `read.mjs` writes a WebKit channel's entries under: `<process> com.apple.WebKit <channel>`. */
const WEBKIT_LINE = new RegExp(
  `com\\.apple\\.WebKit (${WEBKIT_CHANNELS.join('|')}): `,
)

/**
 * The WebContent process the page is in, which the native hierarchy names on its TabDocument. The
 * checkpoint before the tap is the one to read: a later one could name a process the page was swapped
 * into after it.
 */
function webContentPid(directory) {
  const trace = readdirSync(directory)
    .filter((name) => name.startsWith('trace-') && name.endsWith('.xml'))
    .sort()
    .find((name) => name.endsWith('-before-web-click.xml'))
  if (trace === undefined) {
    return null
  }
  const named = /WebViewProcessID=(\d+)/.exec(
    readFileSync(join(directory, trace), 'utf8'),
  )
  return named === null ? null : named[1]
}

/**
 * What the WebKit lines in the tap span say WebKit made of the touch, in one word.
 *
 * `commit` is the whole sequence a tap that focuses goes through: WebKit identified a single tap, decided
 * a click rather than a zoom, and committed it to the page. `no-commit` is the same up to the decision and
 * then nothing committed. `none` is no line at all, which a touch that never reached WebKit leaves.
 */
function gestureOutcome(lines) {
  if (lines === null) {
    return null
  }
  const said = (text) => lines.some((entry) => entry.line.includes(text))
  if (said('commit potential tap')) {
    return 'commit'
  }
  if (said('Single tap identified')) {
    return 'no-commit'
  }
  return lines.length === 0 ? 'none' : 'other'
}

/** `value` as a cell, with `?` for a leg whose trace never recorded it. */
const cell = (value) =>
  value === null || value === undefined
    ? '?'
    : typeof value === 'boolean'
      ? value
        ? 'yes'
        : 'no'
      : String(value)

/** What one leg's directory says. */
function readLeg(directory) {
  const marks = timeline(directory)
  const rows = checkpoints(directory)
  const sent = taps(directory)
  const log = deviceLog(directory)
  // The first tap's own span: the `web` record, which carries both ends whatever arm sent it.
  const firstTap = sent.find((tap) => tap.tap === 'web')
  const from = firstTap === undefined ? null : firstTap.startedAt - window
  const to =
    firstTap === undefined
      ? null
      : (firstTap.finishedAt ?? firstTap.startedAt) + window
  const before = rows.find((row) => row.checkpoint === 'before-web-click')
  const after = rows.find((row) => row.checkpoint === 'after-web-click')
  // The same reading `summarise.mjs` makes: the checkpoint after the tap, else the last one that got an
  // answer out of the page.
  const focusRow =
    typeof after?.page?.fieldFocused === 'boolean'
      ? after
      : [...rows]
          .reverse()
          .find((row) => typeof row.page?.fieldFocused === 'boolean')
  // Only the events of this tap, so a fallback click 20 seconds later is not read as part of it. The page
  // stamps each event with `performance.timeOrigin + event.timeStamp`, the driver's own clock.
  const events =
    firstTap === undefined
      ? []
      : pageEvents(directory).filter(
          (event) => event.epoch >= from && event.epoch <= to,
        )
  const has = (...types) =>
    types.some((type) => events.some((event) => event.type === type))
  // The format string itself is in the log beside each formatted line, so a count of the lines would
  // double. Only the formatted one names a path.
  const skips =
    log === null || firstTap === undefined
      ? null
      : log.filter(
          (entry) =>
            entry.line.includes(SKIP_LINE) &&
            !entry.line.includes('pathIndex:%d') &&
            entry.at >= from &&
            entry.at <= to,
        ).length
  const focused = focusRow?.page?.fieldFocused === true
  const cancelled = has('pointercancel', 'touchcancel')
  const whole = has('pointerdown', 'touchstart') && has('pointerup', 'touchend')
  const kind = focused
    ? 'none'
    : skips > 0
      ? 'skipped-down'
      : whole && !cancelled
        ? 'ignored'
        : 'other'
  // ProcessThrottler's state changes, as MobileSafari logs each one: which WebContent process, which state
  // it went to, and when. Every WebContent process, not only the page's: Safari keeps a prewarmed one
  // beside it, and run 2 read a suspension without saying whose it was.
  const pid = webContentPid(directory)
  const states =
    log === null || firstTap === undefined
      ? []
      : log
          .map((entry) => ({
            at: entry.at,
            found: /\[PID=(\d+)\].*didChangeThrottleState\((\w+)\)/.exec(
              entry.line,
            ),
          }))
          .filter((entry) => entry.found !== null)
          .map((entry) => ({
            at: entry.at,
            pid: entry.found[1],
            state: entry.found[2],
            // Whether it is the process the page is in, which is the only one a tap on the page goes to.
            page: entry.found[1] === pid,
          }))
  // The state the page's own process was last put into at or before the tap, which is the state the tap
  // arrived in.
  const last = states
    .filter((state) => state.page && state.at <= firstTap?.startedAt)
    .at(-1)
  const throttle =
    last === undefined ? null : {...last, ageMs: firstTap.startedAt - last.at}
  return {
    arm: marks.find((row) => row.kind === 'first-tap')?.arm ?? 'unnamed',
    kind,
    read: typeof focusRow?.page?.fieldFocused === 'boolean',
    focused,
    hasFocus: before?.page?.hasFocus,
    visibility: before?.page?.visibilityState,
    atPoint: before?.page?.fieldAtTapPoint,
    afterHasFocus: after?.page?.hasFocus,
    afterVisibility: after?.page?.visibilityState,
    afterAtPoint: after?.page?.fieldAtTapPoint,
    pid,
    throttle,
    tip: tipTimes(log, sent, firstTap),
    dismiss: dismissGap(log, firstTap),
    // Item 4's window: every process's state changes from 5 s before the tap to 1 s after it, so a
    // suspension near a failing tap can be told to be the page's process or another one.
    throttleWindow:
      firstTap === undefined
        ? []
        : states
            .filter(
              (state) =>
                state.at >= firstTap.startedAt - 5000 &&
                state.at <= firstTap.startedAt + 1000,
            )
            .map((state) => ({
              ...state,
              at: state.at - firstTap.startedAt,
            })),
    webkit:
      log === null || firstTap === undefined
        ? null
        : log
            .filter(
              (entry) =>
                WEBKIT_LINE.test(entry.line) &&
                entry.at >= from &&
                entry.at <= to,
            )
            .map((entry) => ({
              at: entry.at - firstTap.startedAt,
              // The channel and the message, without the process that is the same on every one of them.
              line: entry.line.slice(
                entry.line.indexOf('com.apple.WebKit ') + 17,
              ),
            })),
    events: events.map((event) => ({
      type: event.type,
      at: Math.round(event.epoch - firstTap.startedAt),
    })),
  }
}

const legs = readdirSync(root, {withFileTypes: true})
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(root, entry.name))
  .filter((directory) => existsSync(join(directory, 'timeline.jsonl')))
  .sort()
  .map((directory) => ({directory, ...readLeg(directory)}))

if (legs.length === 0) {
  process.stderr.write(
    `No leg under ${root} holds a timeline.jsonl, so there is nothing to read\n`,
  )
  process.exit(1)
}

const header = [
  'leg',
  'arm',
  'focused',
  'kind',
  'hasFocus',
  'visibility',
  'atPoint',
  'throttle',
  'age ms',
  'webkit',
  'lines',
  'tip up',
  'tip closed',
  'after tap',
  'reason',
  'dismiss',
]
const rows = legs.map((leg) => [
  // The leg's own directory name, which the artifact named after its arm and number.
  leg.directory.split('/').pop(),
  leg.arm,
  leg.read ? cell(leg.focused) : '?',
  leg.kind,
  cell(leg.hasFocus),
  cell(leg.visibility),
  cell(leg.atPoint),
  cell(leg.throttle?.state),
  cell(leg.throttle?.ageMs),
  cell(gestureOutcome(leg.webkit)),
  leg.webkit === null ? '?' : String(leg.webkit.length),
  leg.tip === null ? '?' : leg.tip.seen ? seconds(leg.tip.appeared) : 'none',
  seconds(leg.tip?.closed),
  seconds(leg.tip?.afterTap),
  cell(leg.tip?.reason),
  seconds(leg.dismiss),
])

const widths = header.map((cellText, column) =>
  Math.max(cellText.length, ...rows.map((row) => row[column].length)),
)
const line = (cells) =>
  cells
    .map((text, column) => text.padEnd(widths[column]))
    .join('  ')
    .trimEnd()

const out = (text) => process.stdout.write(`${text}\n`)
out(`# ${root}: ${legs.length} legs, tap span ±${window} ms`)
out(line(header))
out(widths.map((width) => '-'.repeat(width)).join('  '))
for (const row of rows) {
  out(line(row))
}

out('')
out('# per leg')
for (const leg of legs) {
  out(`${leg.directory} ${leg.arm} ${leg.kind}`)
  out(
    `  page: before[hasFocus=${cell(leg.hasFocus)} visibility=${cell(leg.visibility)} fieldAtTapPoint=${cell(leg.atPoint)}] after[hasFocus=${cell(leg.afterHasFocus)} visibility=${cell(leg.afterVisibility)} fieldAtTapPoint=${cell(leg.afterAtPoint)}]`,
  )
  out(
    `  events: ${leg.events.map((event) => `${event.type}@${event.at}`).join(' ') || 'none in the tap span'}`,
  )
  out(
    `  tip: ${
      leg.tip === null
        ? 'no device log'
        : leg.tip.seen
          ? `appeared ${seconds(leg.tip.appeared)} s, closed ${seconds(leg.tip.closed)} s, ${seconds(leg.tip.afterTap)} s after the nearest tap before it (${cell(leg.tip.reason)})`
          : 'never appeared in this leg'
    }`,
  )
  out(
    `  popover dismiss after WebKit's Trigger click: ${leg.dismiss === null ? 'no such pair after the tap' : `${seconds(leg.dismiss)} s`}`,
  )
  out(
    `  WebContent: ${cell(leg.pid)}, last throttle state before the tap ${cell(leg.throttle?.state)} ${leg.throttle === null ? '' : `${leg.throttle.ageMs} ms before`}`.trimEnd(),
  )
  out(
    `  throttle -5s..+1s: ${
      leg.throttleWindow
        .map(
          (state) =>
            `${state.pid}${state.page ? '(page)' : ''}=${state.state}@${state.at}`,
        )
        .join(' ') || 'no change on any WebContent process'
    }`,
  )
  if (leg.webkit === null) {
    out('  webkit: no device log')
  } else if (leg.webkit.length === 0) {
    out('  webkit: no line on these channels in the tap span')
  } else {
    for (const entry of leg.webkit) {
      out(`  webkit ${String(entry.at).padStart(6)} ms: ${entry.line}`)
    }
  }
}

out('')
out('# by kind')
for (const kind of ['none', 'ignored', 'skipped-down', 'other']) {
  const own = legs.filter((leg) => leg.kind === kind)
  if (own.length === 0) {
    continue
  }
  // What the legs of one kind have in common, so a reading that splits them is visible as more than one
  // value in a column rather than as a count.
  const spread = (name, of) =>
    `${name}=${[...new Set(own.map((leg) => cell(of(leg))))].sort().join('/')}`
  out(
    `${kind}: ${own.length} of ${legs.length} (${own.map((leg) => leg.directory.split('/').pop()).join(' ')})`,
  )
  out(
    `  ${spread('hasFocus', (leg) => leg.hasFocus)} ${spread('visibility', (leg) => leg.visibility)} ${spread('fieldAtTapPoint', (leg) => leg.atPoint)} ${spread('throttle', (leg) => leg.throttle?.state)} ${spread('webkit', (leg) => gestureOutcome(leg.webkit))}`,
  )
  // The reading this run turns on: the span the tip closed in, and the span the popover dismiss followed
  // WebKit's click by. One kind whose legs all fall in one narrow span is what separates the kinds.
  const range = (name, of, unit) => {
    const values = own.map(of).filter((value) => typeof value === 'number')
    return values.length === 0
      ? `${name}=none`
      : `${name}=${seconds(Math.min(...values))}..${seconds(Math.max(...values))} ${unit}`
  }
  out(
    `  ${range('tip closed after its tap', (leg) => leg.tip?.afterTap, 's')} ${spread('reason', (leg) => leg.tip?.reason)} ${range('dismiss after click', (leg) => leg.dismiss, 's')}`,
  )
}
