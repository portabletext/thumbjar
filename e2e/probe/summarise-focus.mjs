// Scratch cancel probe: not for merge. Run from e2e after Appium has written its debug log.
//
// Writes out/summary.txt. Its first line is the leg's verdict: arm, leg, whether the field took focus,
// whether the touch was cancelled, how long after the page's load event the first tap went out, how far the
// nearest keyboard-list change fell from that tap, and the error if the leg had one.

import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {
  describeKeyboards,
  keyboardChanges,
  nearestKeyboardChange,
  pageEvents,
  readLines,
  timeline,
} from './probe-events.mjs'

const directory = process.argv[2] ?? 'out'
const read = (name) =>
  existsSync(`${directory}/${name}`)
    ? readFileSync(`${directory}/${name}`, 'utf8')
    : ''
// Appium may include terminal colour escapes.
// eslint-disable-next-line no-control-regex
const log = read('appium.log').replace(/\x1b\[[0-9;]*m/g, '')
const lines = log.split('\n').map((raw) => {
  const match = raw.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d):(\d{3})/)
  return {
    raw,
    time: match ? Date.parse(`${match[1]}T${match[2]}.${match[3]}Z`) : NaN,
  }
})
const rows = readLines(directory, 'focus-trace.jsonl')
for (const row of rows) {
  for (const click of row.clicks) {
    const raw = lines
      .filter(
        (line) =>
          line.time >= click.startedAt &&
          line.time <= click.finishedAt &&
          (line.raw.includes(String(row.sessionId).slice(0, 8)) ||
            line.raw.includes(row.sessionId)),
      )
      .map((line) => line.raw)
    const coordinates = raw.flatMap((line) => {
      // WDA /tap payloads use x/y; retain raw lines for other driver formats.
      const x = line.match(/"x"\s*:\s*(-?[\d.]+)/)
      const y = line.match(/"y"\s*:\s*(-?[\d.]+)/)
      return x && y ? [{x: Number(x[1]), y: Number(y[1]), raw: line}] : []
    })
    click.wdaTap = {
      coordinates,
      note: coordinates.length
        ? 'Coordinates from Appium log; inspect raw for coordinate space.'
        : 'No numeric coordinates logged. Native element clicks may resolve the point inside WDA.',
      raw,
    }
  }
}
writeFileSync(
  `${directory}/focus-trace.jsonl`,
  rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''),
)

const arm = process.env.PROBE_ARM || read('arm.txt').trim() || 'unknown'
const leg = process.env.PROBE_LEG ?? 'unknown'
const marks = timeline(directory)
const events = pageEvents(directory)
const outcomes = readLines(directory, 'probe.jsonl')

// Focus: the activeElement one second after the first web tap. Unknown when that checkpoint is missing.
const afterClick = rows.find(
  (row) => row.sessionIndex === 1 && row.checkpoint === 'after-web-click-1s',
)
const activeElement = afterClick?.web?.activeElement ?? null
const focused = activeElement ? activeElement.id === 'ed' : 'unknown'
// Cancelled: the page saw the touch taken away mid-gesture.
const cancelled = events.some(
  (event) => event.type === 'pointercancel' || event.type === 'touchcancel',
)
const firstTap = marks.find((mark) => mark.kind === 'first-tap')
const msToFirstTap = firstTap?.msSincePageLoad ?? 'unknown'
const error = outcomes.find((outcome) => outcome.error)?.error ?? ''

// How far the nearest keyboard-list change fell from the first tap, signed: negative before the tap,
// positive after it. `unknown` when the leg has no first-tap mark or the poll recorded no change at all;
// the poll's own baseline read is not a change.
const keyboards = keyboardChanges(directory)
const nearestChange =
  typeof firstTap?.at === 'number'
    ? nearestKeyboardChange(directory, firstTap.at).nearest
    : null
const kbChangeGapMs = nearestChange
  ? Math.round(nearestChange.at - firstTap.at)
  : 'unknown'

const deviceLog = read('device.log')
const beforeXml = read('trace-1-before-web-click.xml')
const tipInSession1 = beforeXml
  ? /<XCUIElementTypeOther\b[^>]*\bname="TipView"/.test(beforeXml)
  : 'unknown'

const summary = [
  `arm=${arm} leg=${leg} focused=${focused} cancelled=${cancelled} msToFirstTap=${msToFirstTap} kbChangeGapMs=${kbChangeGapMs} error=${JSON.stringify(error)}`,
  `activeElement=${JSON.stringify(activeElement)} session1TipView=${tipInSession1} probe.jsonl=${JSON.stringify(outcomes)}`,
  `device.log: ${deviceLog ? `${deviceLog.split('\n').length} lines` : 'EMPTY'}`,
  `Keyboard reads: ${
    keyboards.length
      ? keyboards
          .map((row) => `${row.at} ${describeKeyboards(row)}`)
          .join(' | ')
      : 'none (the poll wrote no keyboards.jsonl)'
  }`,
  `Keyboards written by ios-boot.sh: ${read('keyboards-written.jsonl').trim().split('\n').filter(Boolean).join(' | ') || 'none'}`,
  `Page events: ${
    events
      .map(
        (event) =>
          `${event.type}@${event.epoch === null ? '?' : Math.round(event.epoch)}${event.isTrusted === false ? '(untrusted)' : ''}`,
      )
      .join(' ') || 'none'
  }`,
  `Marks: ${marks.map((mark) => `${mark.kind}@${mark.at}`).join(' ') || 'none'}`,
  `POST /session responses: ${log.match(/<-- POST \/session \d{3} \d+ ms/g)?.join(', ') ?? 'none'}`,
  `Focus checkpoints: ${rows.length}`,
  ...[...new Set(rows.map((row) => row.sessionIndex))].map((index) => {
    const session = rows.filter((row) => row.sessionIndex === index)
    return `Session ${index}: ${session.map((row) => `${row.checkpoint}: focus=${row.web?.hasFocus}, active=${row.web?.activeElement?.tag}#${row.web?.activeElement?.id}, keyboard=${row.source?.Keyboard}`).join('; ')}`
  }),
  `Setup session: ${read('close-tip.json').trim() || 'none'}`,
  `Probe results: ${read('probe.jsonl').trim() || 'none'}`,
].join('\n')
writeFileSync(`${directory}/summary.txt`, `${summary}\n`)
process.stdout.write(`${summary}\n`)
