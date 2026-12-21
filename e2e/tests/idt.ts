import {appendFileSync, mkdirSync} from 'node:fs'
import {jar} from 'thumbjar/vitest'
import {inject, test} from 'vitest'

// Scratch: repeat the shipped iOS double tap (W3C actions) on the plain page, with page event timing. No assertions.
export function idtCases(keyboard: string) {
  for (let i = 0; i < 24; i++) {
    test(`idt ${i}`, async (context) => {
      let line: Record<string, unknown>
      try {
        const run = await jar(context).page('trace').page('load', 'hello brave new world').thumb.doubleTap(8).run()
        const steps = run.steps.map((step) => ({type: step.type, sel: step.selectionAfter}))
        line = {keyboard, i, steps, state: run.steps.at(-1)?.stateAfter}
      } catch (error) {
        line = {keyboard, i, error: String(error).slice(0, 400)}
      }
      const out = inject('thumbjarOutDir') ?? 'out'
      mkdirSync(out, {recursive: true})
      appendFileSync(`${out}/idt.jsonl`, JSON.stringify(line) + '\n')
      console.log(`IDT ${JSON.stringify(line).slice(0, 2000)}`)
    })
  }
}
