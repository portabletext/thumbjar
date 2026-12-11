#!/usr/bin/env node
// Scratch probe for the iOS ladder's rung 4 (not for merge): prints `out/commit-candidates.json` as
// candidate × attempt, and says plainly when the file is not there rather than guessing.
//
// Three blocks, in the order rung 4 asks its questions in:
//   1. Did "ka" open a composition the page can see? Field text and composition events right after it,
//      which is what a rung 4 fix would have to detect an open composition from.
//   2. Did the candidate close it? `closedByCandidate`, read before the page switch the closing "1"
//      needs, so the switch cannot be mistaken for the candidate's own work.
//   3. Did the attempt end at か1? The scope's end-to-end check, which the page switch can also carry.
//
// Usage: node probe/summarise-commit.mjs [out]

import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const directory = process.argv[2] ?? 'out'
const file = join(directory, 'commit-candidates.json')
const lines = []
const say = (line) => lines.push(line)

if (!existsSync(file)) {
  say(`${file} is not there, so no attempt was recorded.`)
  write()
  process.exit(0)
}

/** @type {Array<Record<string, any>>} */
const results = JSON.parse(readFileSync(file, 'utf8'))
const names = [...new Set(results.map((row) => row.candidate))]
/** The rows of one candidate, in the order they ran. */
const rowsOf = (name) => results.filter((row) => row.candidate === name)

/** One cell per attempt, `pad`ded so the columns line up under the header. */
function row(name, cell) {
  const cells = rowsOf(name).map((attempt) =>
    attempt.attempt === 0
      ? `whole candidate: ${short(attempt.error)}`
      : cell(attempt),
  )
  return `  ${name}\n      ${cells.join('  |  ')}`
}

function short(error) {
  const text = String(error ?? '').replaceAll('\n', ' ')
  return text.length > 70 ? `${text.slice(0, 70)}…` : text
}

/**
 * `yes`, `no` or, for an attempt that ended on an error before it could say, that error alone: an attempt
 * that never got this far has no reading to print beside it, so the cell is the error and nothing else.
 */
function answer(attempt, value, reading) {
  if (value === undefined) {
    return attempt.error ? `ERR ${short(attempt.error)}` : '—'
  }
  return `${value ? 'yes' : 'no'} ${reading()}`
}

say(`# Rung 4 commit candidates, from ${file}`)
say(`${results.length} attempts over ${names.length} candidates.`)

// ── 1. Is an open composition visible from the page? ────────────────────────
say('')
say('## After "ka": what the page alone says')
say('  field text, and the composition events since the page loaded.')
for (const name of names) {
  say(
    row(name, (attempt) => {
      if (attempt.error && attempt.afterKa === undefined) {
        return `ERR ${short(attempt.error)}`
      }
      const reading = attempt.afterKa
      if (reading === undefined) {
        return '—'
      }
      const {open, starts, ends} = reading.composition
      return `${JSON.stringify(reading.text)} ${open ? 'open' : 'closed'} (${starts} start/${ends} end) ${types(reading.events)}`
    }),
  )
}
const opened = results.filter((attempt) => attempt.opened === true).length
const measured = results.filter((attempt) => attempt.attempt !== 0).length
say('')
say(
  `  "ka" left the field reading か with a composition open in ${opened} of ${measured} attempts.`,
)
const labels = new Map()
for (const attempt of results) {
  if (attempt.returnLabel !== undefined) {
    const label = JSON.stringify(attempt.returnLabel)
    labels.set(label, (labels.get(label) ?? 0) + 1)
  }
}
say(
  `  Return's label while the composition was open: ${
    [...labels].map(([label, count]) => `${label} ×${count}`).join(', ') ||
    'never read'
  }`,
)

// ── 2. Did the candidate itself close it? ───────────────────────────────────
say('')
say('## closedByCandidate: the composition was closed before the page switch')
for (const name of names) {
  say(
    row(name, (attempt) =>
      answer(
        attempt,
        attempt.closedByCandidate,
        () =>
          `${JSON.stringify(attempt.afterCandidate?.text ?? null)} ${types(
            attempt.afterCandidate?.events,
          )}`,
      ),
    ),
  )
}
say('')
for (const name of names) {
  const rows = rowsOf(name).filter((attempt) => attempt.attempt !== 0)
  const closed = rows.filter((attempt) => attempt.closedByCandidate === true)
  const errors = rows.filter((attempt) => attempt.error)
  say(
    `  ${name}: closed ${closed.length}/${rows.length}${errors.length ? `, ${errors.length} with an error` : ''}`,
  )
}

// ── 3. Did the attempt end at か1? ──────────────────────────────────────────
say('')
say(
  '## pass: the field read exactly "か1" and a compositionend came before the "1"',
)
for (const name of names) {
  say(
    row(name, (attempt) =>
      answer(attempt, attempt.pass, () =>
        JSON.stringify(attempt.afterOne?.text ?? null),
      ),
    ),
  )
}
say('')
say('  after the page switch alone (before the "1"), which the "1" needed:')
for (const name of names) {
  say(
    row(name, (attempt) =>
      attempt.afterPageSwitch === undefined
        ? attempt.error
          ? `ERR ${short(attempt.error)}`
          : '—'
        : `${attempt.afterPageSwitch.composition.open ? 'open' : 'closed'} ${JSON.stringify(
            attempt.afterPageSwitch.text,
          )}`,
    ),
  )
}

// ── What each candidate left on screen ──────────────────────────────────────
say('')
say('## The keyboard each candidate left on screen')
for (const name of names) {
  say(
    row(
      name,
      (attempt) =>
        `${attempt.layoutAfterCandidate ?? '—'}${attempt.restoredRomaji ? ' (romaji restored)' : ''}`,
    ),
  )
}

// ── Errors in full ──────────────────────────────────────────────────────────
const failed = results.filter((attempt) => attempt.error)
say('')
say(`## Errors (${failed.length})`)
for (const attempt of failed) {
  say(`  ${attempt.candidate} attempt ${attempt.attempt}: ${attempt.error}`)
}

write()

/** The event types of a reading, in order, which is what tells a composition from plain typing. */
function types(events) {
  return events === undefined
    ? ''
    : `[${events.map((event) => event.type).join(' ')}]`
}

function write() {
  const summary = `${lines.join('\n')}\n`
  writeFileSync(join(directory, 'commit-candidates.txt'), summary)
  process.stdout.write(summary)
}
