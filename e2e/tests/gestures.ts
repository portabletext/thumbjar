// SCRATCH (gestures probe P0, branch scratch/gestures-probe, never merges). The probe's cases, shared by
// the Android and iOS gesture files. Each case drives one chain and logs one `GESTURES {json}` line with
// what happened, also appended to `<out>/gestures.jsonl`. Nothing is asserted: a surprise, a refusal or a
// failed run is recorded and the test still passes, so the run finishes. Every touch's full diagnostics
// are in the call's artifact folder as `*-touch<step>.json`, `-before.xml`, `-after.xml` and `-after.jpg`
// (Android) or `.png` (iOS).

import {appendFileSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'
import type {Jar, Run} from 'thumbjar'
import {jar} from 'thumbjar/vitest'
import {inject, test, type TestContext} from 'vitest'

type Platform = 'android' | 'ios'

type Case = {
  id: string
  name: string
  chain: (start: Jar) => Promise<Run>
}

/** Text that wraps to many lines in the 20px field: 80 numbered words, about 480 characters. */
const LONG = Array.from(
  {length: 80},
  (_, index) => `w${String(index).padStart(2, '0')}x`,
).join(' ')

/** Text far longer than one screen, so a target deep in it sits below the fold with the keyboard up. */
const VERY_LONG = Array.from(
  {length: 400},
  (_, index) => `w${String(index).padStart(3, '0')}`,
).join(' ')

/** The probe's cases for one platform and keyboard, named by the brief's letters. */
function cases(platform: Platform, keyboard: string): Case[] {
  const japanese = keyboard === 'ja-JP'
  const russian = keyboard === 'ru-RU'
  const list: Case[] = [
    {
      id: 'a',
      name: "long-press r in 'hello world' (told: selects world 6-11), with the menu and handles (i)",
      chain: (start) =>
        start.page('load', 'hello world').thumb.longPress(8).run(),
    },
    japanese
      ? {
          id: 'b',
          name: 'caret tap on an open composition kyou (told: the case tapCaret exists for)',
          chain: (start) => start.thumb.keys('kyou').tapCaret().run(),
        }
      : {
          id: 'b',
          name: 'caret tap after hel, which Gboard keeps as a composing region',
          chain: (start) =>
            russian
              ? start.thumb.type('мир').tapCaret().run()
              : start.thumb.keys('hel').tapCaret().run(),
        },
    {
      id: 'c',
      name: "tap(6) in 'hello world', then type new (ru-RU мир, ja-JP kyou picked as 今日)",
      chain: (start) => {
        const tapped = start.page('load', 'hello world').thumb.tap(6)
        return (
          japanese
            ? tapped.keys('kyou').pick('今日')
            : russian
              ? tapped.type('мир ')
              : tapped.type('new ')
        ).run()
      },
    },
  ]
  if (russian) {
    return list
  }
  list.push(
    {
      id: 'd1',
      name: "tap at index 0 and the last index of 'hello world'",
      chain: (start) =>
        start.page('load', 'hello world').thumb.tap(0).tap(10).run(),
    },
    {
      id: 'd2',
      name: 'tap a combining e-acute and a ZWJ family emoji in café a👩‍👩‍👧b',
      // Graphemes: c a f é ␠ a 👩‍👩‍👧 b, so é is 3 and the emoji 6.
      chain: (start) =>
        start.page('load', 'café a👩‍👩‍👧b').thumb.tap(3).tap(6).run(),
    },
    {
      id: 'e',
      name: 'tap a grapheme on the second line of wrapped text (index 50; the record says which line it was)',
      chain: (start) => start.page('load', LONG).thumb.tap(50).run(),
    },
    {
      id: 'f',
      name: "tap(2) then longPress(2) in '今日はいい天気'",
      chain: (start) =>
        start.page('load', '今日はいい天気').thumb.tap(2).longPress(2).run(),
    },
    {
      id: 'g1',
      name: 'tap a target deep in a long text without scrolling to it (refused as not visible, or lands)',
      chain: (start) => start.page('load', VERY_LONG).thumb.tap(1500).run(),
    },
    {
      id: 'g2',
      name: 'tap a target deep in a long text after the page scrolled it to the middle of the visual viewport',
      chain: (start) =>
        start
          .page('load', VERY_LONG)
          .page('scroll', {at: 1500})
          .thumb.tap(1500)
          .run(),
    },
    {
      id: 'h1',
      name: 'tap index 400 of the long text before any scroll (browser bars expanded)',
      chain: (start) =>
        start.page('load', VERY_LONG).page('scroll', 0).thumb.tap(400).run(),
    },
    {
      id: 'h2',
      name: 'tap index 400 of the long text after the document scrolled 100px (programmatic; whether the bars collapsed is recorded)',
      chain: (start) =>
        start.page('load', VERY_LONG).page('scroll', 100).thumb.tap(400).run(),
    },
  )
  return list
}

/** Register the probe's cases as tests for `platform` and `keyboard`. */
export function gestureCases(platform: Platform, keyboard: string): void {
  for (const entry of cases(platform, keyboard)) {
    test(`Scenario: gestures ${entry.id}: ${entry.name}`, async (context) => {
      await record(context, platform, keyboard, entry)
    })
  }
}

async function record(
  context: TestContext,
  platform: Platform,
  keyboard: string,
  entry: Case,
): Promise<void> {
  const started = Date.now()
  const line: Record<string, unknown> = {
    case: entry.id,
    name: entry.name,
    platform,
    keyboard,
  }
  try {
    const run = await entry.chain(jar(context))
    line.ok = true
    line.text = run.text
    line.selection = run.selection
    line.steps = run.steps.map((step) => ({
      type: step.type,
      status: step.status,
      ...(step.reason === undefined ? {} : {reason: step.reason}),
      textAfter: step.textAfter,
      selectionAfter: step.selectionAfter,
      focusedAfter: step.focusedAfter,
      events: step.events.map((event) => ({
        type: event.type,
        ...('inputType' in event ? {inputType: event.inputType} : {}),
        ...('data' in event ? {data: event.data} : {}),
      })),
      keys: step.keys,
      ...(step.probe === undefined ? {} : {probe: step.probe}),
    }))
  } catch (error) {
    line.ok = false
    line.error = String(error instanceof Error ? error.message : error)
  }
  line.ms = Date.now() - started
  const json = JSON.stringify(line)
  // oxlint-disable-next-line no-console -- the probe's output is this line
  console.log(`GESTURES ${json}`)
  const out = inject('thumbjarOutDir') ?? 'out'
  try {
    mkdirSync(out, {recursive: true})
    appendFileSync(join(out, 'gestures.jsonl'), `${json}\n`)
  } catch (error) {
    console.warn(`gestures.jsonl not written: ${String(error)}`)
  }
}
