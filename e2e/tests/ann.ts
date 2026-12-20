import {appendFileSync, mkdirSync} from 'node:fs'
import {jar} from 'thumbjar/vitest'
import {inject, test} from 'vitest'

// Scratch: the annotate chain against a plain double tap, with page event timing. No assertions.
export function annCases(keyboard: string) {
  const arms = ['controls', 'prepan'] as const
  for (let i = 0; i < 40; i++) {
    const arm = arms[i % 2]!
    test(`ann ${i} ${arm}`, async (context) => {
      let line: Record<string, unknown>
      try {
        let chain = jar(context).page('trace')
        chain = chain.page('controls')
        let thumb = chain.page('load', 'hello brave new world').thumb
        if (arm === 'prepan') thumb = thumb.tap(0)
        thumb = thumb.doubleTap(8)
        const run = await thumb.run()
        const steps = run.steps.map((step) => ({type: step.type, sel: step.selectionAfter}))
        line = {keyboard, i, arm, steps, state: run.steps.at(-1)?.stateAfter}
      } catch (error) {
        line = {keyboard, i, arm, error: String(error).slice(0, 400)}
      }
      const out = inject('thumbjarOutDir') ?? 'out'
      mkdirSync(out, {recursive: true})
      appendFileSync(`${out}/ann.jsonl`, JSON.stringify(line) + '\n')
      console.log(`ANN ${JSON.stringify(line).slice(0, 2000)}`)
    })
  }
}
