// Scratch cancel probe: not for merge. Shared reading of out/timeline.jsonl and out/focus-trace.jsonl.
import {existsSync, readFileSync} from 'node:fs'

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

/**
 * Every page event the probe recorded, most complete dump first, each with `epoch`: the host-clock time of
 * `performance.timeOrigin + event.timeStamp`, which is the clock out/device.log is on. Rows are deduplicated
 * on type and timeStamp, since each dump repeats the ones before it.
 */
export function pageEvents(directory) {
  const dumps = [
    ...readLines(directory, 'timeline.jsonl')
      .filter((row) => row.kind === 'page-events' && Array.isArray(row.events))
      .map((row) => row.events),
    ...readLines(directory, 'focus-trace.jsonl')
      .map((row) => row.web?.events)
      .filter(Array.isArray),
  ]
  const seen = new Set()
  const events = []
  for (const dump of dumps) {
    for (const event of dump) {
      const key = `${event.type}:${event.timestamp}:${event.listener}`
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

/** The probe's own marks, in the order it wrote them. */
export function timeline(directory) {
  return readLines(directory, 'timeline.jsonl')
}

/**
 * The keyboard list as `.github/scripts/keyboards-poll.sh` saw it, oldest first. The first row is the
 * baseline the poll read before the simulator booted, so it is flagged `baseline` and is not a change: every
 * later row is one. `at` is milliseconds since the epoch on the host's clock, the clock the probe's marks and
 * `device.log` are on.
 */
export function keyboardChanges(directory) {
  return readLines(directory, 'keyboards.jsonl')
    .sort((one, other) => (one.at ?? 0) - (other.at ?? 0))
    .map((row, index) => ({...row, baseline: index === 0}))
}

/** How a keyboards.jsonl row reads in one line. */
export function describeKeyboards(row) {
  const list = Array.isArray(row.AppleKeyboards)
    ? row.AppleKeyboards.join(',')
    : JSON.stringify(row.AppleKeyboards ?? null)
  return `AppleKeyboards=[${list}] AddingEmojiKeybordHandled=${JSON.stringify(row.AddingEmojiKeybordHandled ?? null)}${row.baseline ? ' (baseline read)' : ''}`
}

/**
 * The change nearest `centre`, and the nearest one on each side of it. The baseline read is not a change, so
 * it is left out: it is the state the leg booted into, not something that happened near the tap.
 */
export function nearestKeyboardChange(directory, centre) {
  const changes = keyboardChanges(directory).filter((row) => !row.baseline)
  const before = changes.filter((row) => row.at <= centre).at(-1) ?? null
  const after = changes.find((row) => row.at > centre) ?? null
  const nearest = [before, after]
    .filter(Boolean)
    .reduce(
      (best, row) =>
        best === null || Math.abs(row.at - centre) < Math.abs(best.at - centre)
          ? row
          : best,
      null,
    )
  return {before, after, nearest}
}
