// Scratch diagnosis probe for thumbjar#78: not for merge. Ported from probe/ios-reliability (5a910b9).
// Shared reading of out/timeline.jsonl and out/focus-trace.jsonl.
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
