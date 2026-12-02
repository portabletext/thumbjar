import {appendFileSync, mkdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {runOnDevice, type Run, type Step} from 'thumbjar'
import {expect, inject, type TestContext} from 'vitest'
import {blocksOf, type Seed} from '../src/value.ts'

/** One scenario: what the page starts with, the steps, and what to assert. */
export type Scenario = {
  /** The starting text of `src/seed.ts`; the page opens with one empty block without it. */
  seed?: Seed
  steps: Step[]
  /** Accepted final texts, asserted softly. */
  text?: string[]
  /** The editor's blocks (`src/value.ts`), asserted softly with `toMatchObject`. */
  blocks?: unknown[]
  /** The offset a leading `caret` page step must leave the selection at. */
  caret?: number
}

/** A word Gboard may have capitalised, with or without the space that committed it. */
export function word(text: string): unknown {
  return expect.stringMatching(new RegExp(`^${text}[ \u00a0]?$`, 'i'))
}

/** The installed versions the page was built from, read from `demo/node_modules`. */
const VERSIONS = Object.fromEntries(
  ['@portabletext/editor', '@portabletext/plugin-markdown-shortcuts'].map(
    (name) => [
      name,
      (
        JSON.parse(
          readFileSync(
            new URL(`../node_modules/${name}/package.json`, import.meta.url),
            'utf8',
          ),
        ) as {version: string}
      ).version,
    ],
  ),
)

/** How many times a composition started while another was still open. */
function nestedCompositions(run: Run): number {
  let nested = 0
  let open = false
  for (const event of run.events) {
    if (event.type === 'compositionstart') {
      if (open) {
        nested += 1
      }
      open = true
    } else if (event.type === 'compositionend') {
      open = false
    }
  }
  return nested
}

function compositionstartPerStep(run: Run): number[] {
  return run.steps.map(
    (step) =>
      step.events.filter((event) => event.type === 'compositionstart').length,
  )
}

function writeResult(line: Record<string, unknown>): void {
  const outDir = inject('thumbjarOutDir') ?? 'out'
  mkdirSync(outDir, {recursive: true})
  appendFileSync(join(outDir, 'results.jsonl'), `${JSON.stringify(line)}\n`)
}

/**
 * Run `scenario` on the device in the calling test, append its result to `out/results.jsonl` and assert
 * on it softly, so every check of a scenario reports. Without an expected `text` or `blocks` the result
 * is the data.
 */
export async function runScenario(
  context: TestContext,
  scenario: Scenario,
): Promise<void> {
  const base = {
    keyboard: inject('thumbjar')?.keyboard,
    scenario: context.task.name,
    versions: VERSIONS,
  }
  let run: Run
  try {
    run = await runOnDevice(context, {
      ...(scenario.seed ? {page: `pte.html?seed=${scenario.seed}`} : {}),
      steps: scenario.steps,
    })
  } catch (error) {
    // A step the driver could not finish, such as a candidate Gboard did not offer, is a result too.
    // The step records are in the error message and in `out/<keyboard>-<slug>.json`.
    writeResult({
      ...base,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
  const blocks = blocksOf(run.state)
  const nested = nestedCompositions(run)
  writeResult({
    ...base,
    text: run.text,
    blocks,
    steps: run.steps.map((step) => ({
      type: step.type,
      status: step.status,
      ...(step.reason === undefined ? {} : {reason: step.reason}),
      textAfter: step.textAfter,
      selectionAfter: step.selectionAfter,
    })),
    compositionstartPerStep: compositionstartPerStep(run),
    nested,
  })

  if (scenario.caret !== undefined) {
    expect
      .soft(run.steps[0]?.selectionAfter, 'caret landed')
      .toEqual({anchor: scenario.caret, focus: scenario.caret})
  }
  if (scenario.text) {
    expect.soft(run.text, 'text').toBeOneOf(scenario.text)
  }
  if (scenario.blocks) {
    expect.soft(blocks, 'blocks').toMatchObject(scenario.blocks)
  }
  expect.soft(nested, 'nested compositions').toBe(0)
}
