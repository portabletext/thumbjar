#!/usr/bin/env node
// Scratch cancel probe: not for merge.
//
// Prints the out/device.log lines around the moment the first web tap was taken away from the page, so a
// failing leg and a passing one can be diffed. The centre is the first `pointercancel` the page recorded,
// or, when the page recorded none, the moment the probe sent its first tap. Both are on this host's clock:
// a page event's is `performance.timeOrigin + event.timeStamp`, which out/device.log's timestamps share.
//
// It also prints the nearest out/keyboards.jsonl change on each side of that centre, with the gap in
// milliseconds, so a cancel that coincides with iOS rewriting the keyboard list is visible without reading
// the file. Those changes are reported however far away they are: a change 40 s before the tap is still
// worth seeing, and the gap says how far it is.
//
// Usage: node probe/cancel-window.mjs [out] [±milliseconds]

import {existsSync, readFileSync} from 'node:fs'
import {
  describeKeyboards,
  nearestKeyboardChange,
  pageEvents,
  timeline,
} from './probe-events.mjs'

const directory = process.argv[2] ?? 'out'
const window = Number(process.argv[3] ?? 500)
if (!Number.isFinite(window) || window <= 0) {
  process.stderr.write(`Not a window in milliseconds: ${process.argv[3]}\n`)
  process.exit(2)
}

const events = pageEvents(directory)
const cancel = events.find((event) => event.type === 'pointercancel')
const firstTap = timeline(directory).find((row) => row.kind === 'first-tap')
const centre = cancel?.epoch ?? firstTap?.at ?? null
const centredOn = cancel
  ? `first pointercancel on ${cancel.target?.tag ?? '?'}#${cancel.target?.id ?? ''}`
  : firstTap
    ? 'first tap sent (the page recorded no pointercancel)'
    : null

if (centre === null) {
  process.stderr.write(
    `No pointercancel in the page events and no first-tap mark in ${directory}/timeline.jsonl, so there is no window to print.\n`,
  )
  process.exit(1)
}

// `log stream --style compact` writes `HH:mm:ss.ffffff` with no date: the leg's own date comes from the
// probe's marks, which are on the same clock and the same run.
const anchor = timeline(directory)[0]?.at ?? centre
const day = new Date(anchor)
const path = `${directory}/device.log`
if (!existsSync(path)) {
  process.stderr.write(`No ${path}: the leg captured no device log.\n`)
  process.exit(1)
}
const lines = readFileSync(path, 'utf8').split('\n')
const matched = []
for (const line of lines) {
  const stamp = /^(\d\d):(\d\d):(\d\d)\.(\d+)/.exec(line)
  if (!stamp) {
    continue
  }
  const [, hours, minutes, seconds, fraction] = stamp
  const at = Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate(),
    Number(hours),
    Number(minutes),
    Number(seconds),
    Math.round(Number(`0.${fraction}`) * 1000),
  )
  // The log has no date, so a line can land on the day before or after the anchor's.
  const DAY = 86_400_000
  const offset = [at - DAY, at, at + DAY]
    .map((candidate) => candidate - centre)
    .reduce((best, one) => (Math.abs(one) < Math.abs(best) ? one : best))
  if (Math.abs(offset) <= window) {
    matched.push({offset, line})
  }
}

process.stdout.write(
  `# ${directory}: ±${window} ms around ${centredOn}, ${new Date(centre).toISOString()}\n`,
)
process.stdout.write(
  `# page events in the window: ${
    events
      .filter((event) => Math.abs((event.epoch ?? 0) - centre) <= window)
      .map(
        (event) =>
          `${event.epoch - centre >= 0 ? '+' : ''}${Math.round(event.epoch - centre)} ${event.type}`,
      )
      .join(', ') || 'none'
  }\n`,
)
const keyboards = nearestKeyboardChange(directory, centre)
const gap = (row) =>
  `${row.at - centre >= 0 ? '+' : ''}${Math.round(row.at - centre)} ms`
process.stdout.write(
  `# nearest keyboards.jsonl change before the centre: ${
    keyboards.before
      ? `${gap(keyboards.before)}  ${describeKeyboards(keyboards.before)}`
      : 'none'
  }\n`,
)
process.stdout.write(
  `# nearest keyboards.jsonl change after the centre: ${
    keyboards.after
      ? `${gap(keyboards.after)}  ${describeKeyboards(keyboards.after)}`
      : 'none'
  }\n`,
)
process.stdout.write(`# device.log lines in the window: ${matched.length}\n`)
for (const {offset, line} of matched) {
  process.stdout.write(
    `${offset >= 0 ? '+' : ''}${String(Math.round(offset)).padStart(5)} ms  ${line}\n`,
  )
}
