// Wait for Gboard's Japanese dictionary and check that Gboard converts with it, for the Japanese prep.
//
// Gboard downloads the dictionary after the Japanese layout is added and logs its load from 80 to 176
// seconds after boot. A Mozc session created before that line never converts, `kyou` only ever offers
// きょう, and the switch to Japanese after it rebuilds the session, logging `RELOADED`.
//
// Usage, run by `thumbjar prepare --keyboard ja-JP`:
//   node dist/prepare/dictionary.js wait <outdir> <booted>                wait for the load line until `DICTIONARY_LOAD_SECONDS` after `booted`, host epoch seconds
//   node dist/prepare/dictionary.js reload <outdir> <booted> <page url>  on an emulator thumbjar found running, restart Gboard on the page's field and wait as `wait` does for a load line after the restart
//   node dist/prepare/dictionary.js check <outdir> <page url> [marker]    switch to Japanese, type `kyou` in the page's field and delete it, never committing; after `reload`, with the marker it logged
// All read `<outdir>/boot-logcat.txt`, and exit non-zero with a `DICTIONARY FAILED:` line when the
// dictionary is not ready: `wait` and `reload` exit `NOT_LOADED_STATUS`, 3, when no load line came by their
// deadline or Gboard could not map its dictionary file, and every other failure exits 1.

import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {adb, adbOutput} from '../device/adb.ts'
import {Device} from '../device/u2.ts'
import {errorRepr, pyRepr, sleep} from '../device/util.ts'
import {
  bootLines,
  captureFault,
  confirmDictionary,
  dictionaryLines,
  faultFrom,
  parseCapture,
  reloadDictionary,
  waitForDictionary,
  type Capture,
  type WaitResult,
  type WaitSource,
} from '../gboard/dictionary.ts'
import {
  openScratchKeyboard,
  raiseJapaneseKeyboard,
  scratchKeyboard,
  selectGboard,
} from '../gboard/scratch-keyboard.ts'
import {closeChrome} from '../gboard/typing.ts'
import {versionName} from './diagnose.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
// The status `wait` exits with when no load line came by its deadline. `prepare` exits with it too, as
// its `DICTIONARY_NOT_LOADED_STATUS`, keep the two in sync.
const NOT_LOADED_STATUS = 3
// Each adb call of the wait, so its last read, the version query included, ends within `DICTIONARY_WAIT_TAIL_SECONDS`.
const ADB_SECONDS = 10

function main(): Promise<void> {
  const [mode, out, argument] = process.argv.slice(2)
  if (
    mode === 'wait' &&
    out !== undefined &&
    argument !== undefined &&
    /^\d+$/.test(argument)
  ) {
    return wait(out, Number(argument))
  }
  const pageUrl = process.argv[5]
  if (
    mode === 'reload' &&
    out !== undefined &&
    argument !== undefined &&
    /^\d+$/.test(argument) &&
    pageUrl !== undefined
  ) {
    return reload(out, Number(argument), pageUrl)
  }
  if (mode === 'check' && out !== undefined && argument !== undefined) {
    return check(out, argument, process.argv[5])
  }
  // A rejection, not a throw, so the usage error goes out as a `DICTIONARY FAILED:` line too.
  return Promise.reject(
    new Error(
      'usage: node dist/prepare/dictionary.js wait <outdir> <booted> | reload <outdir> <booted> <page url> | check <outdir> <page url> [marker]',
    ),
  )
}

async function wait(out: string, booted: number): Promise<void> {
  const bootId = await deviceBootId()
  log(
    `DICTIONARY waiting for the load line until 360s after the emulator came online, now ${secondsSince(booted)}s`,
  )
  report(
    await waitForDictionary(waitSource(out, bootId), booted),
    booted,
    'after the emulator came online',
  )
}

async function reload(
  out: string,
  booted: number,
  pageUrl: string,
): Promise<void> {
  const bootId = await deviceBootId()
  log(
    `DICTIONARY restarting Gboard on this running emulator and waiting for the load line after the restart until 360s after the run started, now ${secondsSince(booted)}s`,
  )
  let device: Device | undefined
  try {
    const outcome = await reloadDictionary(
      {
        markCapture: async () => {
          const marker = `thumbjar-prep-restart-${randomUUID()}`
          await adb(['shell', 'log', '-t', 'thumbjar', marker], ADB_SECONDS)
          // `prepare` hands it to `check`: the buffer may still hold an earlier run's restart marker.
          log(`DICTIONARY restart marker ${marker}`)
          return marker
        },
        forceStop: async () => {
          await adb(['shell', 'am', 'force-stop', GBOARD], ADB_SECONDS)
          log('DICTIONARY force-stopped Gboard')
        },
        selectGboard: async () => {
          await selectGboard()
          log('DICTIONARY selected Gboard as the input method')
        },
        raise: async () => {
          device = await raiseJapaneseKeyboard(
            pageUrl,
            () => Device.connect(),
            out,
          )
          log('DICTIONARY raised Gboard on Japanese')
        },
      },
      waitSource(out, bootId),
      booted,
    )
    report(outcome, booted, 'after the run started')
  } finally {
    await closeChrome()
    await device?.close().catch(() => {})
  }
}

function waitSource(out: string, bootId: string): WaitSource {
  return {
    bootId,
    readCapture: () =>
      Promise.resolve(readFileSync(`${out}/boot-logcat.txt`, 'utf8')),
    deviceTime,
    hostTime: () => Date.now() / 1000,
    gboardVersion,
    waiting: (seconds) =>
      log(`DICTIONARY still waiting ${seconds.toFixed(0)}s after boot`),
    sleep,
  }
}

function report(outcome: WaitResult, booted: number, since: string): void {
  if (outcome.kind === 'not-loaded' || outcome.kind === 'broken') {
    throw new NotLoadedError(outcome.reason)
  }
  if (outcome.kind === 'failed') {
    throw new Error(outcome.reason)
  }
  log(
    `DICTIONARY loaded ${(outcome.line.time - booted).toFixed(1)}s ${since}: ${outcome.line.text.trim()}`,
  )
}

async function check(
  out: string,
  pageUrl: string,
  restart: string | undefined,
): Promise<void> {
  const bootId = await deviceBootId()
  let device: Device | undefined
  try {
    device = await openScratchKeyboard(pageUrl, () => Device.connect(), out)
    const confirmation = await confirmDictionary(
      scratchKeyboard(device, out),
      bootId,
      restart,
    )
    log(
      `DICTIONARY switch ${confirmation.switch}, strip ${pyRepr(confirmation.labels)}, field ${pyRepr(confirmation.text)} composing=${confirmation.open}`,
    )
    if (confirmation.reloaded !== undefined) {
      log(`DICTIONARY session rebuilt: ${confirmation.reloaded.text.trim()}`)
    }
    if (confirmation.failure !== undefined) {
      const capture = readCapture(out)
      const now = await deviceTime()
      // After the reload only what Gboard logged after the restart counts, so lines dropped before it do not matter.
      const fault =
        restart === undefined
          ? captureFault(capture, bootId, now)
          : faultFrom(capture, bootId, restart, now)
      const marked =
        bootLines(capture, bootId).find((line) =>
          line.text.includes(restart ?? confirmation.marker),
        )?.time ?? -Infinity
      const excerpt = dictionaryLines(capture, bootId, restart)
        .filter(
          (line) =>
            line.time >= marked - 60 ||
            line.text.includes('ensureSession') ||
            line.text.includes('onCurrentInputMethodEntryChanged'),
        )
        .map((line) => line.text.trim())
      throw new Error(
        `Gboard did not convert with its Japanese dictionary after the switch: ${confirmation.failure}.${fault === undefined ? '' : ` The boot capture is incomplete: ${fault}.`}\nLog excerpt:\n${excerpt.join('\n') || '(no dictionary line)'}`,
      )
    }
  } finally {
    await closeChrome()
    await device?.close().catch(() => {})
  }
}

class NotLoadedError extends Error {
  override name = 'NotLoadedError'
}

function readCapture(out: string): Capture {
  return parseCapture(readFileSync(`${out}/boot-logcat.txt`, 'utf8'))
}

async function deviceBootId(): Promise<string> {
  const bootId = (
    await adb(['shell', 'cat', '/proc/sys/kernel/random/boot_id'], ADB_SECONDS)
  ).trim()
  if (bootId === '') {
    throw new Error('the device gave no boot id')
  }
  return bootId
}

async function deviceTime(): Promise<number> {
  return Number((await adb(['shell', 'date', '+%s'], ADB_SECONDS)).trim())
}

async function gboardVersion(): Promise<string> {
  try {
    return (
      versionName(
        await adbOutput(['shell', 'dumpsys', 'package', GBOARD], ADB_SECONDS),
      ) ?? 'of unknown version'
    )
  } catch (error) {
    return `of unknown version (${errorRepr(error)})`
  }
}

function secondsSince(booted: number): string {
  return (Date.now() / 1000 - booted).toFixed(0)
}

function log(line: string): void {
  process.stdout.write(`${line}\n`)
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    // The first line is the reason `prepare` quotes in its PREP FAILED line.
    console.error(
      `DICTIONARY FAILED: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exit(error instanceof NotLoadedError ? NOT_LOADED_STATUS : 1)
  },
)
