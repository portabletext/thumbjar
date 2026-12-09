// Scratch diagnosis probe for thumbjar#78: not for merge.
//
// Records what the iOS backend saw while it worked, so a failure on a GitHub macOS runner can be read
// afterwards without the simulator. It is off unless THUMBJAR_DUMP names a directory, and when it is off
// every call here returns 0 and writes nothing, so the backend behaves exactly as it does without it.
//
// Two files, as in the dump proven on the Mac (probe-dump3-base.sh):
//   <dir>/xml/<n>.xml       one native `mobile: source`, numbered in the order it was read
//   <dir>/events.txt        `<n> <kind> <detail> <epoch ms>`, one line per source, tap, field read or clear
// The numbers are shared, so an events.txt line and the source it named are the same `n`. A source may
// carry a `tag`, which goes into its file name as well, so the sources around a named tap are obvious from
// a directory listing.

import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

let count = 0
let made: string | undefined

/** The dump directory, or `undefined` while the dump is off. Its `xml/` is created on first use. */
function dumpDirectory(): string | undefined {
  const directory = process.env.THUMBJAR_DUMP
  if (!directory) {
    return undefined
  }
  if (made !== directory) {
    mkdirSync(join(directory, 'xml'), {recursive: true})
    made = directory
  }
  return directory
}

/** Forget which directory was prepared, for a test that changes THUMBJAR_DUMP between cases. */
export function resetDump(): void {
  made = undefined
  count = 0
}

/** One line of events.txt, and the number it was given, or 0 while the dump is off. */
export function dumpEvent(kind: string, detail: string): number {
  const directory = dumpDirectory()
  if (!directory) {
    return 0
  }
  count++
  appendFileSync(
    join(directory, 'events.txt'),
    `${count} ${kind} ${detail} ${Date.now()}\n`,
  )
  return count
}

/**
 * One native source, written to `xml/<n>.xml` with an events.txt line of its own, and the number it was
 * given, or 0 while the dump is off. `tag` names why it was read, and goes into the file name too.
 */
export function dumpSource(xml: string, tag = ''): number {
  const directory = dumpDirectory()
  if (!directory) {
    return 0
  }
  const at = dumpEvent('source', tag)
  writeFileSync(
    join(
      directory,
      'xml',
      `${String(at).padStart(5, '0')}${tag ? `-${tag}` : ''}.xml`,
    ),
    xml,
  )
  return at
}
