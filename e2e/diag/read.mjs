// Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge.
//
// Shared reading of what one leg left in its out directory: the driver's `timeline.jsonl` and
// `focus-trace.jsonl` (src/ios/diagnose.ts), and the simulator's `device.ndjson` (`log show --style
// ndjson`). Every time here is milliseconds since the epoch on the runner's clock, which is the clock the
// device log's timestamps are on, so a page event and a log entry can be put on one line.
//
// It also reads the earlier cancel probe's artifacts (branch probe/ios-reliability), whose files hold the
// same facts under other names: `device.log` for the log, `web` for a checkpoint's page reading, `clicks`
// for its taps, and one mark per tap named after the tap rather than `tap-sent` and `tap-returned`. Those
// are the only legs there are to try these scripts on before a dispatch, so each reader below takes either
// shape and says so where it does.

import {existsSync, readFileSync} from 'node:fs'

/** Each JSON line of `<directory>/<name>`, skipping anything that is not one. An absent file reads as none. */
export function readLines(directory, name) {
  const path = `${directory}/${name}`
  if (!existsSync(path)) {
    return []
  }
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
}

/** The driver's marks, oldest first. */
export function timeline(directory) {
  return readLines(directory, 'timeline.jsonl').sort(
    (one, other) => (one.at ?? 0) - (other.at ?? 0),
  )
}

/**
 * The driver's checkpoints, in the order it wrote them, each with `page`: what the page said about itself.
 * The earlier probe wrote that under `web` and had no `fieldFocused`, so one is derived there from the
 * active element, which in `e2e/page/editor.html` is the field when its id is `ed`.
 */
export function checkpoints(directory) {
  return readLines(directory, 'focus-trace.jsonl').map((row) => {
    if (row.page !== undefined) {
      return row
    }
    const page = row.web ?? undefined
    return {
      ...row,
      taps: row.taps ?? row.clicks,
      page:
        page === undefined
          ? undefined
          : {
              ...page,
              fieldFocused:
                typeof page.activeElement?.id === 'string'
                  ? page.activeElement.id === 'ed'
                  : undefined,
            },
    }
  })
}

/**
 * Every page event the leg recorded, oldest first, each with `epoch`: `performance.timeOrigin +
 * event.timeStamp` on the host's clock, falling back to the page's own `Date.now()` when the page gave no
 * origin.
 *
 * Each dump repeats the events before it, and the window listener and the field's listener both see an
 * event that reaches the field, so rows are deduplicated on the event itself, its type and timestamp, and
 * not on which listener saw it: one tap is one line here, however many listeners it passed.
 */
export function pageEvents(directory) {
  const dumps = [
    ...timeline(directory)
      .filter((row) => row.kind === 'page-events' && Array.isArray(row.events))
      .map((row) => row.events),
    ...checkpoints(directory)
      .map((row) => row.page?.events)
      .filter((events) => Array.isArray(events)),
  ]
  const seen = new Set()
  const events = []
  for (const dump of dumps) {
    for (const event of dump) {
      const key = `${event.type}:${event.timestamp}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      events.push({
        ...event,
        epoch:
          typeof event.timeOrigin === 'number' &&
          typeof event.timestamp === 'number'
            ? event.timeOrigin + event.timestamp
            : (event.time ?? null),
      })
    }
  }
  return events.sort((one, other) => (one.epoch ?? 0) - (other.epoch ?? 0))
}

/**
 * The taps the leg sent, oldest first: each `tap-returned` mark, which carries the whole record, and any
 * tap that was still out when the session ended, from its `tap-sent` mark alone. The earlier probe named
 * both marks after the tap itself, `web` and `native-textview`, and told them apart by whether the mark
 * carries a `finishedAt`, so those are read the same way.
 */
const PROBE_TAPS = new Set(['web', 'native-textview'])

export function taps(directory) {
  const marks = timeline(directory).map((row) =>
    PROBE_TAPS.has(row.kind)
      ? {
          ...row,
          tap: row.kind,
          kind: row.finishedAt === undefined ? 'tap-sent' : 'tap-returned',
          ...(row.finishedAt === undefined
            ? {}
            : {ok: true, ms: row.finishedAt - row.startedAt}),
        }
      : row,
  )
  const returned = marks.filter((row) => row.kind === 'tap-returned')
  const unanswered = marks.filter(
    (row) =>
      row.kind === 'tap-sent' &&
      !returned.some((answer) => answer.startedAt === row.startedAt),
  )
  return [...returned, ...unanswered].sort(
    (one, other) => (one.startedAt ?? 0) - (other.startedAt ?? 0),
  )
}

/**
 * `<directory>/device.ndjson` as entries with `at`, the host-clock time of the log's own `timestamp`
 * (`2026-12-09 09:56:40.472015+0000`), and `line`, the entry in one line. `log show --style ndjson` writes
 * one JSON object per entry plus a header object, and an entry without a parsable timestamp is skipped.
 * Entries are not always in time order in the file, so they are sorted. The earlier probe wrote the same
 * ndjson to `device.log`, which is read when there is no `device.ndjson`.
 */
export function deviceLog(directory) {
  const path = [`${directory}/device.ndjson`, `${directory}/device.log`].find(
    (candidate) => existsSync(candidate),
  )
  if (path === undefined) {
    return null
  }
  const entries = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.startsWith('{')) {
      continue
    }
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const at = logTime(entry.timestamp)
    if (at === null) {
      continue
    }
    // Some entries carry no `processImagePath`, so the sender and the subsystem stand in for it.
    const process =
      (entry.processImagePath ?? '').split('/').pop() ||
      entry.process ||
      (entry.senderImagePath ?? '').split('/').pop() ||
      '?'
    const where = [process, entry.subsystem, entry.category]
      .filter(Boolean)
      .join(' ')
    entries.push({
      at,
      type: entry.messageType ?? entry.eventType ?? '',
      line: `${where}: ${entry.eventMessage ?? entry.eventType ?? ''}`,
    })
  }
  return entries.sort((one, other) => one.at - other.at)
}

/**
 * `log show`'s UTC timestamp as milliseconds since the epoch, or `null` when it is not one. The offset is
 * always written, and `log show --start` is given a `+0000` time, so a runner in another zone still reads
 * the same instant.
 */
export function logTime(timestamp) {
  const stamp =
    /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.(\d+)([+-])(\d\d):?(\d\d)$/.exec(
      String(timestamp ?? '').trim(),
    )
  if (!stamp) {
    return null
  }
  const [
    ,
    year,
    month,
    date,
    hours,
    minutes,
    seconds,
    fraction,
    sign,
    offsetHours,
    offsetMinutes,
  ] = stamp
  const offset =
    (sign === '-' ? -1 : 1) *
    (Number(offsetHours) * 60 + Number(offsetMinutes)) *
    60_000
  return (
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(date),
      Number(hours),
      Number(minutes),
      Number(seconds),
      Math.round(Number(`0.${fraction}`) * 1000),
    ) - offset
  )
}

/** One page event in a line: its type, who saw it and where it landed. */
export function describeEvent(event) {
  const target = `${event.target?.tag ?? '?'}#${event.target?.id ?? ''}`
  return `${event.type}@${target}${event.isTrusted === false ? '(untrusted)' : ''}`
}

/**
 * The moments the log window is worth centring on, oldest first: every tap the leg sent, and the first
 * `pointercancel` or `touchcancel` the page recorded, which is the moment the touch was taken away.
 */
export function centres(directory) {
  const cancel = pageEvents(directory).find(
    (event) =>
      (event.type === 'pointercancel' || event.type === 'touchcancel') &&
      event.epoch !== null,
  )
  return [
    ...taps(directory).map((tap) => ({
      at: tap.startedAt,
      name: `the ${tap.tap} tap`,
    })),
    ...(cancel
      ? [
          {
            at: cancel.epoch,
            name: `the first ${cancel.type} on ${cancel.target?.tag ?? '?'}#${cancel.target?.id ?? ''}`,
          },
        ]
      : []),
  ]
    .filter((centre) => typeof centre.at === 'number')
    .sort((one, other) => one.at - other.at)
}
