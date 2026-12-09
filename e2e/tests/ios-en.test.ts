import {appendFileSync, mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

// Scratch cancel probe: not for merge. One Appium session per leg, typing `kyou` after `x`, so the leg's one
// session is session 1 on a simulator whose WebDriverAgent the setup warm-up already built. It records whether
// iOS capitalised the word but does not assert on case. One JSON line goes to out/probe.jsonl.
// thumbjar-test-count: 1

const PROBE_TESTS = 1
const outDir = fileURLToPath(new URL('../out/', import.meta.url))
const probeFile = `${outDir}probe.jsonl`

function record(line: Record<string, unknown>): void {
  mkdirSync(outDir, {recursive: true})
  appendFileSync(probeFile, `${JSON.stringify(line)}\n`)
}

for (let index = 0; index < PROBE_TESTS; index++) {
  test(`iOS probe ${String(index + 1).padStart(2, '0')}: page load then typing`, async (context) => {
    process.env.THUMBJAR_PROBE_SESSION = String(index + 1)
    const startedAt = Date.now()
    let text: string | null
    try {
      const run = await jar(context)
        .page('load', 'x')
        .thumb.keys('kyou')
        .space()
        .run()
      text = run.text === null ? null : run.text.replaceAll(' ', ' ')
    } catch (error) {
      record({
        index,
        text: null,
        capitalised: null,
        ok: false,
        seconds: (Date.now() - startedAt) / 1000,
        error: String(error).split('\n')[0],
      })
      throw error
    }
    const ok = text !== null && /^x ?[kK]you ?$/.test(text)
    record({
      index,
      text,
      capitalised: text !== null && /^x ?K/.test(text),
      ok,
      seconds: (Date.now() - startedAt) / 1000,
    })
    expect(text).toMatch(/^x ?[kK]you ?$/)
  })
}
