#!/usr/bin/env node
// Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge.
//
// Reads every leg of a run, downloaded side by side, and prints one table: per arm, how many legs ran it,
// how many left the field focused, how many had the touch taken away, how many needed the native fallback
// click, and how many have backboardd's skip line near the tap.
//
// That last one is run 1's finding. backboardd logs "didn't see a previous touch down or range-in event
// for pathIndex:N; skipping event" when it is handed a touch whose own down it never saw, so the path is
// still "touching" when XCTest's virtual digitizer detaches and the path is cancelled.
//
// A leg counts when a skip line falls inside the first tap's own span, from the request leaving to
// WebDriverAgent answering it, widened by the window at each end. On run 1's legs that reading is the
// cancel exactly: all 4 cancelled legs have skip lines in the tap's span, and none of the other 8 do.
// Two of those 8 do log skip lines, 16 and 29 seconds after the tap, long past its span and past a
// keyboard that had come up; the span is what tells those from a tap that was skipped.
//
// Each leg is one directory holding what its artifact held: `timeline.jsonl` for the driver's marks and
// the arm, `focus-trace.jsonl` for what the page said at each checkpoint, `device.ndjson` for the
// simulator's log. A directory with no `timeline.jsonl` is not a leg and is skipped.
//
// Usage: node diag/arms.mjs <directory of leg directories> [window in milliseconds, 400 by default]

import {existsSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {checkpoints, deviceLog, pageEvents, taps, timeline} from './read.mjs'

const root = process.argv[2]
const window = Number(process.argv[3] ?? 400)
if (root === undefined) {
  process.stderr.write(
    'Usage: node diag/arms.mjs <directory of leg directories> [window in milliseconds]\n',
  )
  process.exit(2)
}
if (!Number.isFinite(window) || window <= 0) {
  process.stderr.write(`Not a window in milliseconds: ${process.argv[3]}\n`)
  process.exit(2)
}

/** backboardd's line for a touch whose own down it never saw, which run 1 found on every cancelled leg. */
const SKIP_LINE = "didn't see a previous touch down or range-in event"

/** What one leg's directory says. */
function readLeg(directory) {
  const marks = timeline(directory)
  const rows = checkpoints(directory)
  const sent = taps(directory)
  const events = pageEvents(directory)
  const log = deviceLog(directory)
  // The first tap's own span: the `web` record, which carries both ends whatever arm sent it.
  const firstTap = sent.find((tap) => tap.tap === 'web')
  // The same reading `summarise.mjs` makes: the checkpoint after the tap, else the last one that got an
  // answer out of the page.
  const afterTap = rows.find((row) => row.checkpoint === 'after-web-click')
  const focusRow =
    typeof afterTap?.page?.fieldFocused === 'boolean'
      ? afterTap
      : [...rows]
          .reverse()
          .find((row) => typeof row.page?.fieldFocused === 'boolean')
  // The format string itself is in the log beside each formatted line, so a count of the lines would
  // double. Only the formatted one names a path.
  const skips =
    log === null || firstTap === undefined
      ? null
      : log.filter(
          (entry) =>
            entry.line.includes(SKIP_LINE) &&
            !entry.line.includes('pathIndex:%d') &&
            entry.at >= firstTap.startedAt - window &&
            entry.at <= (firstTap.finishedAt ?? firstTap.startedAt) + window,
        )
  return {
    // The arm the driver wrote on its `first-tap` mark. Run 1 had one arm and named none, so a leg from
    // it is `unnamed` rather than counted under an arm it never ran.
    arm: marks.find((row) => row.kind === 'first-tap')?.arm ?? 'unnamed',
    focused: focusRow?.page?.fieldFocused === true,
    read: typeof focusRow?.page?.fieldFocused === 'boolean',
    cancelled: events.some(
      (event) => event.type === 'pointercancel' || event.type === 'touchcancel',
    ),
    fallback: sent.some((tap) => tap.tap === 'native-textview'),
    skips: skips === null ? null : skips.length,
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
    `No leg under ${root} holds a timeline.jsonl, so there is nothing to compare\n`,
  )
  process.exit(1)
}

const arms = [...new Set(legs.map((leg) => leg.arm))].sort()
const rows = arms.map((arm) => {
  const own = legs.filter((leg) => leg.arm === arm)
  const logged = own.filter((leg) => leg.skips !== null)
  return [
    arm,
    String(own.length),
    // A leg whose page was never read cannot say whether the field ended up focused, so it is counted
    // apart rather than as a leg that failed to focus.
    `${own.filter((leg) => leg.focused).length}/${own.filter((leg) => leg.read).length}`,
    String(own.filter((leg) => leg.cancelled).length),
    String(own.filter((leg) => leg.fallback).length),
    // Only legs that captured a device log can answer this one.
    `${logged.filter((leg) => leg.skips > 0).length}/${logged.length}`,
  ]
})

const header = [
  'arm',
  'legs',
  'focused',
  'cancelled',
  'fallback',
  `skip line ±${window} ms`,
]
const widths = header.map((cell, column) =>
  Math.max(cell.length, ...rows.map((row) => row[column].length)),
)
const line = (cells) =>
  cells
    .map((cell, column) => cell.padEnd(widths[column]))
    .join('  ')
    .trimEnd()

const out = (text) => process.stdout.write(`${text}\n`)
out(`# ${root}: ${legs.length} legs, ${arms.length} arms`)
out(line(header))
out(widths.map((width) => '-'.repeat(width)).join('  '))
for (const row of rows) {
  out(line(row))
}
out('')
out('# per leg')
for (const leg of legs) {
  out(
    `${leg.directory} arm=${leg.arm} focused=${leg.read ? leg.focused : 'unknown'} cancelled=${leg.cancelled} fallback=${leg.fallback} skipLines=${leg.skips ?? 'no device log'}`,
  )
}
