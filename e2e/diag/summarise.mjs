#!/usr/bin/env node
// Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge.
//
// Reads one leg's out directory and says, in one block, what happened to its first tap: which arm sent it,
// whether the field ended up focused, the page events in order, whether the native fallback click was
// needed and whether it worked, and, when the leg failed, the device log around each tap. Writes
// `out/summary.txt` beside what it prints, so the artifact holds the same block the job summary does.
//
// Usage: node diag/summarise.mjs [out]

import {execFileSync} from 'node:child_process'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {
  checkpoints,
  deviceLog,
  describeEvent,
  pageEvents,
  taps,
  timeline,
} from './read.mjs'

const directory = process.argv[2] ?? 'out'
const leg = process.env.DIAG_LEG ?? 'unknown'

const read = (name) =>
  existsSync(`${directory}/${name}`)
    ? readFileSync(`${directory}/${name}`, 'utf8')
    : ''
const readJson = (name) => {
  try {
    return JSON.parse(read(name))
  } catch {
    return null
  }
}

const marks = timeline(directory)
const events = pageEvents(directory)
const rows = checkpoints(directory)
const sent = taps(directory)
const log = deviceLog(directory)
const verdict = readJson('verdict.json')

/** The mark of `kind`, the first one, since every kind below is written at most once per session. */
const mark = (kind) => marks.find((row) => row.kind === kind)

// Focused: what the checkpoint after the web click read, else the last checkpoint that read the page at
// all. `unknown` when no checkpoint got an answer out of the page, which a leg whose session never opened
// has.
const afterWebClick = rows.find((row) => row.checkpoint === 'after-web-click')
const lastPage = [...rows]
  .reverse()
  .find((row) => typeof row.page?.fieldFocused === 'boolean')
const focusRow =
  typeof afterWebClick?.page?.fieldFocused === 'boolean'
    ? afterWebClick
    : lastPage
const focused = focusRow?.page?.fieldFocused ?? 'unknown'
const activeElement = focusRow?.page?.activeElement ?? null

// The fallback ran when a `native-textview` tap went out. It worked when the keyboard came up after it:
// the driver's own `keyboard-up` mark says so, and for the earlier probe, which wrote no such mark, the
// checkpoint taken right after that click says it instead, by whether the native hierarchy held a keyboard.
const fallbackTap = sent.find((tap) => tap.tap === 'native-textview')
const keyboardUp = mark('keyboard-up')
const afterFallback = rows.find(
  (row) => row.checkpoint === 'after-native-textview-click',
)
const fallback =
  fallbackTap === undefined
    ? 'not needed: the keyboard came up after the web click'
    : keyboardUp?.phase === 'native'
      ? `worked: the keyboard came up ${keyboardUp.waitedMs} ms after it`
      : keyboardUp !== undefined
        ? `inconclusive: the keyboard came up in the ${keyboardUp.phase} phase`
        : afterFallback?.source?.Keyboard === true
          ? 'worked: the checkpoint after it found a keyboard'
          : afterFallback === undefined
            ? 'unknown: no keyboard-up mark and no checkpoint after it'
            : 'did not work: the checkpoint after it found no keyboard'

const cancelled = events.some(
  (event) => event.type === 'pointercancel' || event.type === 'touchcancel',
)
const firstTap = mark('first-tap')
/**
 * How long before the first tap each moment of the session was. The driver's own mark carries it; the
 * earlier probe's mark did not, so there it is measured from the marks around it.
 */
const sinceFirstTap =
  firstTap === undefined
    ? 'no first-tap mark: this leg never sent one'
    : (firstTap.sinceMs ??
      Object.fromEntries(
        ['session-open', 'safari-seen', 'page-loaded']
          .map((kind) => [kind, mark(kind)])
          .filter(([, row]) => row !== undefined)
          .map(([kind, row]) => [kind, firstTap.at - row.at]),
      ))
const covers = (row) =>
  Object.entries(row.source ?? {})
    .filter(([, present]) => present === true)
    .map(([cover]) => cover)
    .join(',') || 'none'

// The leg failed when its driver said so, or when no verdict was written at all, which a run that never
// got to its tests leaves behind.
const failures =
  verdict === null
    ? ['no verdict.json: the run never finished its tests']
    : (verdict.tests ?? [])
        .filter((test) => test.outcome !== 'passed')
        .map((test) => `${test.name}: ${test.outcome}`)

// The arm that sent the first tap, which the driver writes on its own mark (src/ios/first-tap.ts). A leg
// from run 1, which had one arm and never named it, says so rather than claiming an arm it never ran.
const arm = firstTap?.arm ?? 'unnamed'

const lines = [
  `leg=${leg} arm=${arm} focused=${focused} cancelled=${cancelled} fallback=${fallbackTap === undefined ? 'no' : 'yes'} failures=${failures.length}`,
  `activeElement=${JSON.stringify(activeElement)}`,
  `time to the first tap, per moment of the session: ${JSON.stringify(sinceFirstTap)}`,
  `fallback: ${fallback}`,
  `taps: ${
    sent
      .map(
        (tap) =>
          `${tap.tap} ${tap.ok === true ? 'ok' : tap.ok === false ? `failed (${tap.error})` : 'never answered'} in ${tap.ms ?? '?'} ms`,
      )
      .join(' | ') || 'none'
  }`,
  `page events: ${
    events
      .map(
        (event) =>
          `${describeEvent(event)}${firstTap ? `@${Math.round(event.epoch - firstTap.at)}ms` : ''}`,
      )
      .join(' ') || 'none'
  }`,
  `checkpoints: ${
    rows
      .map(
        (row) =>
          `${row.checkpoint}[focus=${row.page?.fieldFocused ?? '?'} active=${row.page?.activeElement?.tag ?? '?'}#${row.page?.activeElement?.id ?? ''} covers=${covers(row)}]`,
      )
      .join(' ') || 'none'
  }`,
  `marks: ${marks.map((row) => `${row.kind}@${row.at}`).join(' ') || 'none'}`,
  `device.ndjson: ${log === null ? 'NOT THERE' : `${log.length} entries`}`,
  `sim.txt: ${read('sim.txt').trim().split('\n').join(' | ') || 'none'}`,
  `verdict: ${failures.length === 0 ? (verdict === null ? 'none' : 'every test passed') : failures.join('; ')}`,
]

// A failing leg gets its log windows here too, so the one block says both what the page saw and what the
// simulator was doing around it. A passing leg's windows stay in its own cancel-window.txt.
if (failures.length > 0) {
  lines.push('', '--- device log around each tap ---')
  try {
    lines.push(
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL('cancel-window.mjs', import.meta.url)),
          directory,
          '3000',
        ],
        {encoding: 'utf8'},
      ).trimEnd(),
    )
  } catch (error) {
    // cancel-window exits 1 when the leg captured no device log, and its output is still worth keeping.
    lines.push(
      (error.stdout ?? '').trimEnd() ||
        `cancel-window failed: ${String(error)}`,
    )
  }
}

const summary = `${lines.join('\n')}\n`
writeFileSync(`${directory}/summary.txt`, summary)
process.stdout.write(summary)
