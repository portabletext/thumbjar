import {appendFileSync, mkdirSync} from 'node:fs'
import {jar} from 'thumbjar/vitest'
import {inject, test} from 'vitest'

// Scratch: repeat a double tap and record what each one selected. No assertions.
export function dtapCases(device: string, keyboard: string) {
  for (let i = 0; i < 12; i++) {
    test(`dtap ${i}`, async (context) => {
      let line: Record<string, unknown>
      try {
        const run = await jar(context)
          .page('load', 'hello brave new world')
          .thumb.doubleTap(8)
          .run()
        line = {device, keyboard, i, sel: run.steps[1]?.selectionAfter}
      } catch (error) {
        line = {device, keyboard, i, error: String(error).slice(0, 300)}
      }
      const out = inject('thumbjarOutDir') ?? 'out'
      mkdirSync(out, {recursive: true})
      appendFileSync(`${out}/dtap.jsonl`, JSON.stringify(line) + '\n')
      console.log(`DTAP ${JSON.stringify(line)}`)
    })
  }
}
