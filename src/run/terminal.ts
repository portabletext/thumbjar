// How `thumbjar run` renders itself for a person at a terminal: a checklist of the stages they wait on, with the
// detail in the out directory. Off a terminal, in CI and through a pipe, every PHASE line goes to stdout instead.

import {isAbsolute, relative} from 'node:path'
import {styleText} from 'node:util'

/**
 * Whether the run prints the short account a person at a terminal can read, keeping the detail in `out`. Off a
 * terminal, in CI and through a pipe, every line goes to stdout as it always did.
 */
export function onTerminal(): boolean {
  return process.stdout.isTTY === true
}

/**
 * `text` in `styles`, for stdout. `styleText` reads the stream, NO_COLOR and FORCE_COLOR, so a pipe, a dumb
 * terminal and a reader who asked for no colour all get the text alone.
 */
export function paint(
  styles: Parameters<typeof styleText>[0],
  text: string,
): string {
  return styleText(styles, text, {stream: process.stdout})
}

/** A path as the reader of a terminal in the working directory knows it, `out/prepare.log`, else in full. */
export function shown(path: string): string {
  const inside = relative(process.cwd(), path)
  return inside === '' || inside.startsWith('..') || isAbsolute(inside)
    ? path
    : inside
}

const MARKS = {
  done: {sign: '✓', colour: 'green'},
  failed: {sign: '✗', colour: 'red'},
  active: {sign: '▸', colour: 'cyan'},
} as const

/** The column the dim detail of a stage starts in, so the durations of the stages above each other line up. */
const DETAIL_COLUMN = 29

/**
 * One line of the terminal's checklist: the mark of the stage, what it did, and its detail, a duration or a path,
 * dim after it. A failed stage says the whole of why in red; nothing of a line is left out to fit the column.
 */
export function item(
  kind: keyof typeof MARKS,
  label: string,
  detail?: string,
): string {
  const {sign, colour} = MARKS[kind]
  const text = kind === 'failed' ? paint([colour], label) : label
  const line = `  ${paint([colour], sign)} ${text}`
  if (detail === undefined) {
    return line
  }
  const width = 4 + label.length
  return `${line}${' '.repeat(Math.max(2, DETAIL_COLUMN - width))}${paint(['dim'], detail)}`
}

/** A line under a stage that tells the reader where the run is, which the stage's own mark then answers. */
function note(message: string): string {
  return `    ${paint(['dim'], message)}`
}

/**
 * The terminal's rendering of a PHASE line: the checklist item it is, for the lines the run knows, and the line
 * itself, indented, for any other. Every line reaches the terminal either way: this chooses how it reads, not
 * whether it is shown.
 */
export function pretty(message: string): string {
  if (
    /^(PREP FAILED|DEVICE NOT CLOSED|RECORDS NOT CLEARED|RUN TIMED OUT)/.test(
      message,
    ) ||
    /^tests rc=/.test(message) ||
    /^diagnostics after the tests rc=/.test(message) ||
    /^device check: /.test(message)
  ) {
    return item('failed', message)
  }
  const device = /^device: ([^]*)$/.exec(message)
  if (device === null) {
    return `  ${message}`
  }
  const rest = device[1]!
  const booted = /^([^]*) booted in (\d+s)$/.exec(rest)
  if (booted !== null) {
    return item('done', `${booted[1]!} booted`, booted[2]!)
  }
  if (/^closed /.test(rest) || / has exited$/.test(rest)) {
    return item('done', rest)
  }
  const booting = /^(booting the .*?), its output in (.+)$/.exec(rest)
  if (booting !== null) {
    // The boot announces itself as the prep does, and the `booted` line above is the stage's own mark.
    return item('active', booting[1]!, shown(booting[2]!))
  }
  // The choice as it happens: which device the run picked, and why there was more than one.
  return note(rest)
}

/**
 * The one line a terminal is not shown that the stage does not mark quiet itself: the wait for the device to
 * finish booting, which the ▸ above it and the ✓ below it already say. It is in `phases.log` as every PHASE line is.
 */
export const WAITING = /^device: waiting for \S+ to finish booting$/

/**
 * A PHASE line a terminal is not shown: one that says only that a stage the run always takes went as it should. Any
 * other line, a failure or a message added later among them, reaches the terminal without being named here.
 */
export const QUIET = {quiet: true} as const
