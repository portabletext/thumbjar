import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {jar} from 'thumbjar/vitest'
import {inject, test} from 'vitest'

// Scratch: repeat the shipped iOS double tap (W3C actions) on the plain page, with page event timing. No assertions.
export function idtCases(keyboard: string) {
  const arms = [
    {arm: 'current', hold: 50, gap: 80},
    {arm: 'human', hold: 90, gap: 120},
    {arm: 'slow', hold: 90, gap: 220},
  ]
  for (let i = 0; i < 48; i++) {
    const timing = arms[i % 3]!
    test(`idt ${i} ${timing.arm}`, async (context) => {
      let line: Record<string, unknown>
      writeFileSync('/tmp/thumbjar-dtap-timing.json', JSON.stringify(timing))
      try {
        const run = await jar(context).page('trace').page('load', 'hello brave new world').thumb.doubleTap(8).run()
        const steps = run.steps.map((step) => ({type: step.type, sel: step.selectionAfter}))
        line = {keyboard, i, arm: timing.arm, steps, state: run.steps.at(-1)?.stateAfter}
      } catch (error) {
        line = {keyboard, i, arm: timing.arm, error: String(error).slice(0, 400)}
      }
      const out = inject('thumbjarOutDir') ?? 'out'
      mkdirSync(out, {recursive: true})
      appendFileSync(`${out}/idt.jsonl`, JSON.stringify(line) + '\n')
      console.log(`IDT ${JSON.stringify(line).slice(0, 2000)}`)
    })
  }
}
