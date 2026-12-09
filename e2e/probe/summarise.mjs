#!/usr/bin/env node
// Scratch diagnosis probe for thumbjar#78: not for merge. Writes <out>/summary.txt for one leg.
//
// It answers the leg's three questions from the files the leg left behind, and says plainly when a file is
// missing rather than guessing:
//   1. a failed `tap(name)` in src/ios/typing.ts: the space-slot key's name and label in the last source
//      that tap read, which is the key between `more` and `Return`;
//   2. a failed 確定 check in src/ios/key-map.ts: the ten grids `committed()` read after the tap;
//   3. the first session's first tap: focused, cancelled, or no events at all.
// It also lists every space label the dump saw, with its page, and what the field changed by after each
// space tap, which is the record of what 半角空白 types.
//
// Usage: node probe/summarise.mjs [out] [keyboard] [leg]

import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {
  describe,
  dumpEvents,
  grid,
  pageName,
  sourceOf,
  spaceKey,
} from './dump-reader.mjs'
import {pageEvents, readLines, timeline} from './probe-events.mjs'

const directory = process.argv[2] ?? 'out'
const keyboard = process.argv[3] ?? (process.env.PROBE_KEYBOARD || 'unknown')
const leg = process.argv[4] ?? (process.env.PROBE_LEG || 'unknown')
const read = (name) =>
  existsSync(join(directory, name))
    ? readFileSync(join(directory, name), 'utf8')
    : ''

const events = dumpEvents(directory)
const lines = []
const say = (line) => lines.push(line)

// ── The tests, cold then warm ────────────────────────────────────────────────
/** The outcome of one `vitest run`, from the log the workflow saved. */
function testOutcome(name) {
  // oxlint-disable-next-line no-control-regex -- vitest colours its output, and ESC is what starts a colour
  const log = read(name).replace(/\x1b\[[0-9;]*m/g, '')
  if (!log) {
    return `${name}: missing (the leg never got this far)`
  }
  // A global-setup failure, which is how a cold leg usually ends, never reaches a `Tests` line: the key
  // map walk throws before any test runs, and vitest prints it as an unhandled error.
  const counts =
    log.match(/^\s*Tests\s+.*$/m)?.[0].trim() ??
    (/Unhandled Error/.test(log)
      ? 'no test ran: the run failed before the tests (global setup, the key map walk)'
      : 'no Tests line and no unhandled error: the run was cut off')
  const cases = [...log.matchAll(/^\s*[✓×↓]\s+(.*?)(?:\s+\d+ms)?$/gm)]
    .map(([line]) => line.trim())
    .join('\n    ')
  const errors = [...log.matchAll(/^\s*(?:\w*Error):\s*(.*)$/gm)]
    .map(([, message]) => message.trim())
    .slice(0, 6)
  return [
    `${name}: ${counts}`,
    cases && `    ${cases}`,
    ...errors.map((message) => `    error: ${message}`),
  ]
    .filter(Boolean)
    .join('\n')
}

say(`keyboard=${keyboard} leg=${leg}`)
say('')
say('## Tests')
say(testOutcome('run-cold.log'))
say(testOutcome('run-warm.log'))
say(`verdict.json: ${read('verdict.json').trim() ? 'written' : 'missing'}`)

// ── 1. A failed tap(name) ────────────────────────────────────────────────────
say('')
say('## tap(name) in src/ios/typing.ts')
const gaveUp = events.filter(
  (event) => event.kind === 'tapkey' && event.detail.endsWith('gaveup'),
)
const taps = events.filter((event) => event.kind === 'tapkey')
say(`${taps.length} tap(name) calls, ${gaveUp.length} of which found no key.`)
if (!taps.length) {
  say(
    'No tap(name) call was dumped: either no compose, enter or backspace step',
  )
  say('ran, or THUMBJAR_DUMP was unset.')
}
for (const failure of gaveUp) {
  const name = failure.detail.replace(/ gaveup$/, '')
  // `tap()` dumps the source it is about to search, then the line below, then the source it gave up on.
  const last = events
    .filter((event) => event.kind === 'source' && event.n < failure.n)
    .at(-1)
  const after = events.find(
    (event) => event.kind === 'source' && event.n > failure.n,
  )
  for (const [when, event] of [
    ['when it started looking', last],
    ['when it gave up', after],
  ]) {
    const xml = sourceOf(event)
    if (!xml) {
      say(
        `tap(${name}) ${when}: no source (${event ? 'file missing' : 'not read'})`,
      )
      continue
    }
    const keys = grid(xml)
    const space = spaceKey(keys)
    say(
      `tap(${name}) ${when} (source ${event.n}, ${event.xml}): page ${pageName(keys)}`,
    )
    say(
      `    space slot (the key between \`more\` and \`Return\`): ${
        space
          ? `name=${JSON.stringify(space.id)} label=${JSON.stringify(space.label)} at ${space.center.join(',')}`
          : 'no single key there'
      }`,
    )
    say(`    keys: ${describe(keys)}`)
  }
}

// ── 2. A failed 確定 check ───────────────────────────────────────────────────
say('')
say('## 確定 (commit) in src/ios/key-map.ts')
/** The Return key's label in a source, which reads 確定 while a composition is open. */
function returnLabel(xml) {
  return grid(xml).find(({id}) => id === 'Return')?.label ?? null
}
// `committed()` taps 確定 then reads the source up to ten times. A tap at the Return key's centre whose
// next ten sources all still show 確定 is the failing one.
const sources = events.filter((event) => event.kind === 'source')
const commitTaps = []
for (const [index, event] of events.entries()) {
  if (event.kind !== 'tap') {
    continue
  }
  const before = events
    .slice(0, index)
    .findLast((earlier) => earlier.kind === 'source')
  const xml = sourceOf(before)
  if (!xml) {
    continue
  }
  const ret = grid(xml).find(({id}) => id === 'Return')
  if (ret && ret.label === '確定' && ret.center.join(',') === event.detail) {
    const after = sources.filter((source) => source.n > event.n).slice(0, 10)
    commitTaps.push({
      tap: event,
      reads: after.map((source) => ({
        source,
        label: returnLabel(sourceOf(source) ?? ''),
      })),
    })
  }
}
say(`${commitTaps.length} taps on a Return key reading 確定.`)
const stuck = commitTaps.filter(
  ({reads}) =>
    reads.length === 10 && reads.every(({label}) => label === '確定'),
)
if (!stuck.length && commitTaps.length) {
  say('Every one of them committed within ten reads.')
}
for (const {tap, reads} of stuck) {
  say(
    `確定 tap at ${tap.detail} (event ${tap.n}, ${new Date(tap.at).toISOString()}) never committed.`,
  )
  say('    the 10 grids committed() read after it:')
  for (const {source, label} of reads) {
    const keys = grid(sourceOf(source) ?? '')
    const space = spaceKey(keys)
    say(
      `    ${String(source.n).padStart(5)} +${source.at - tap.at} ms  Return=${JSON.stringify(label)}  page=${pageName(keys)}  space=${
        space ? JSON.stringify(space.label) : 'none'
      }  ${describe(keys)}`,
    )
  }
  const next = events.find(
    (event) => event.kind === 'tap' && event.n > reads.at(-1).source.n,
  )
  say(
    `    the next tap after the ten reads: ${
      next
        ? `${next.detail} at +${next.at - tap.at} ms (event ${next.n})`
        : 'none'
    }`,
  )
}

// ── Space keys and what they typed ───────────────────────────────────────────
say('')
say('## Space keys')
// Every label the space slot showed, with the page it showed on and how often.
const labels = new Map()
for (const event of sources) {
  const xml = sourceOf(event)
  if (!xml) {
    continue
  }
  const keys = grid(xml)
  const space = spaceKey(keys)
  if (!space) {
    continue
  }
  const key = `${JSON.stringify(space.label)} on ${pageName(keys)}`
  labels.set(key, (labels.get(key) ?? 0) + 1)
}
say(
  labels.size
    ? [...labels]
        .sort((one, other) => other[1] - one[1])
        .map(([label, count]) => `    ${String(count).padStart(5)} ${label}`)
        .join('\n')
    : '    no source showed a space key',
)
// What the field changed by after each tap that landed on the space slot.
say('  taps on the space slot, and what the field read before and after:')
const spaceTaps = []
for (const [index, event] of events.entries()) {
  if (event.kind !== 'tap') {
    continue
  }
  const before = events
    .slice(0, index)
    .findLast((earlier) => earlier.kind === 'source')
  const xml = sourceOf(before)
  const space = xml && spaceKey(grid(xml))
  if (!space || space.center.join(',') !== event.detail) {
    continue
  }
  const valueBefore = events
    .slice(0, index)
    .findLast((earlier) => earlier.kind === 'value')
  const valueAfter = events
    .slice(index + 1)
    .find((later) => later.kind === 'value')
  spaceTaps.push(
    `    ${String(event.n).padStart(5)} label=${JSON.stringify(space.label)} page=${pageName(
      grid(xml),
    )} before=${valueBefore?.detail ?? 'none'} after=${valueAfter?.detail ?? 'none'}`,
  )
}
say(spaceTaps.join('\n') || '    none')

// ── 3. The first session's first tap ─────────────────────────────────────────
say('')
say('## First tap of session 1')
const focusRows = readLines(directory, 'focus-trace.jsonl')
const marks = timeline(directory)
const pageRows = pageEvents(directory)
const afterClick = focusRows.find(
  (row) => row.sessionIndex === 1 && row.checkpoint === 'after-web-click-1s',
)
const activeElement = afterClick?.web?.activeElement ?? null
const cancelled = pageRows.some(
  (event) => event.type === 'pointercancel' || event.type === 'touchcancel',
)
const verdict = !pageRows.length
  ? 'no events'
  : cancelled
    ? 'cancelled'
    : activeElement?.id === 'ed'
      ? 'focused'
      : activeElement
        ? `not focused (activeElement ${JSON.stringify(activeElement)})`
        : 'unknown (no after-web-click-1s checkpoint)'
say(`verdict: ${verdict}`)
const firstTap = marks.find((mark) => mark.kind === 'first-tap')
say(
  `msToFirstTap=${firstTap?.msSincePageLoad ?? 'unknown'} checkpoints=${focusRows.length} pageEvents=${pageRows.length}`,
)
say(
  `page events: ${
    pageRows
      .map(
        (event) =>
          `${event.type}@${event.epoch === null ? '?' : Math.round(event.epoch)}${
            event.isTrusted === false ? '(untrusted)' : ''
          }`,
      )
      .join(' ') || 'none'
  }`,
)
for (const index of [...new Set(focusRows.map((row) => row.sessionIndex))]) {
  say(
    `session ${index}: ${focusRows
      .filter((row) => row.sessionIndex === index)
      .map(
        (row) =>
          `${row.checkpoint}: focus=${row.web?.hasFocus}, active=${row.web?.activeElement?.tag}#${row.web?.activeElement?.id}, keyboard=${row.source?.Keyboard}`,
      )
      .join('; ')}`,
  )
}
const deviceLog = read('device.log')
say(
  `device.log: ${deviceLog ? `${deviceLog.split('\n').length} lines` : 'EMPTY'}`,
)

// ── The dump itself ──────────────────────────────────────────────────────────
say('')
say('## Dump')
say(
  `events.txt: ${events.length} events (${sources.length} sources, ${
    events.filter((event) => event.kind === 'tap').length
  } taps, ${events.filter((event) => event.kind === 'value').length} field reads, ${
    events.filter((event) => event.kind === 'clear').length
  } clears, ${events.filter((event) => event.kind === 'dumpfail').length} failed dumps)`,
)
say(
  `sources with no file on disk: ${sources.filter((event) => !event.xml).length}`,
)

// ── Commit candidates ───────────────────────────────────────────────────────
const candidatesFile = join(directory, 'commit-candidates.json')
if (existsSync(candidatesFile)) {
  say('')
  say('## Commit candidates')
  const candidates = JSON.parse(readFileSync(candidatesFile, 'utf8'))
  const names = [...new Set(candidates.map((r) => r.candidate))]
  for (const name of names) {
    const rows = candidates.filter((r) => r.candidate === name)
    const cells = rows.map((r) => {
      if (r.error) {
        return `ERR`
      }
      return `${r.pass ? 'PASS' : 'FAIL'}[${JSON.stringify(r.afterA?.text ?? null)}]`
    })
    say(`  ${name}: ${cells.join(' | ')}`)
  }
}

const summary = `${lines.join('\n')}\n`
writeFileSync(join(directory, 'summary.txt'), summary)
process.stdout.write(summary)
