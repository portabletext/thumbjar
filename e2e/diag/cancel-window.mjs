#!/usr/bin/env node
// Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge.
//
// Prints the simulator's own log around each moment the first tap could have been taken away from the
// page, so a leg whose keyboard never came up can be read next to one whose did. There is one window per
// tap the leg sent and, when the page recorded one, one around the first `pointercancel` or `touchcancel`.
//
// The log is `out/device.ndjson`, what `xcrun simctl spawn <udid> log show --style ndjson` wrote after the
// session: one JSON object per entry, each with a full UTC timestamp, `2026-12-09 09:56:40.472015+0000`.
// A page event's own time is `performance.timeOrigin + event.timeStamp`, the same host clock the driver's
// marks are on, so both sides of a window line up without any further conversion.
//
// Usage: node diag/cancel-window.mjs [out] [±milliseconds, 3000 by default]

import {
  centres,
  deviceLog,
  describeEvent,
  pageEvents,
  timeline,
} from './read.mjs'

const directory = process.argv[2] ?? 'out'
const window = Number(process.argv[3] ?? 3000)
if (!Number.isFinite(window) || window <= 0) {
  process.stderr.write(`Not a window in milliseconds: ${process.argv[3]}\n`)
  process.exit(2)
}

const log = deviceLog(directory)
const events = pageEvents(directory)
const marks = timeline(directory)
const windows = centres(directory)

const out = (line) => process.stdout.write(`${line}\n`)
/** A time's distance from the centre, signed, as the lines are read against it. */
const gap = (at, centre) =>
  `${at - centre >= 0 ? '+' : ''}${String(Math.round(at - centre)).padStart(6)} ms`

out(`# ${directory}: device log windows of ±${window} ms`)
out(
  `# device.ndjson: ${
    log === null
      ? 'NOT THERE, so this leg captured no device log and no window can be read'
      : `${log.length} entries${
          log.length > 0
            ? `, ${new Date(log[0].at).toISOString()} to ${new Date(log.at(-1).at).toISOString()}`
            : ''
        }`
  }`,
)
out(
  `# driver marks: ${marks.map((mark) => `${mark.kind}@${mark.at}`).join(' ') || 'none'}`,
)
out(
  `# page events: ${events.map((event) => `${describeEvent(event)}@${event.epoch === null ? '?' : Math.round(event.epoch)}`).join(' ') || 'none'}`,
)

if (windows.length === 0) {
  out('# no tap and no cancel in this leg, so there is no window to centre on')
  process.exit(log === null ? 1 : 0)
}

for (const centre of windows) {
  out('')
  out(
    `## ±${window} ms around ${centre.name}, ${new Date(centre.at).toISOString()}`,
  )
  const near = events.filter(
    (event) =>
      event.epoch !== null && Math.abs(event.epoch - centre.at) <= window,
  )
  out(
    `# page events in the window: ${
      near
        .map(
          (event) =>
            `${gap(event.epoch, centre.at).trim()} ${describeEvent(event)}`,
        )
        .join(', ') || 'none'
    }`,
  )
  if (log === null) {
    out('# device.ndjson is not there, so this window has no log lines')
    continue
  }
  const lines = log.filter((entry) => Math.abs(entry.at - centre.at) <= window)
  out(`# device.ndjson entries in the window: ${lines.length}`)
  for (const entry of lines) {
    out(
      `${gap(entry.at, centre.at)}  ${entry.type ? `[${entry.type}] ` : ''}${entry.line}`,
    )
  }
}

process.exit(log === null ? 1 : 0)
