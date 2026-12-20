import {appendFileSync, mkdirSync} from 'node:fs'
import {jar} from 'thumbjar/vitest'
import {inject, test} from 'vitest'

// Scratch: repeat a double tap and record what each one selected. No assertions.
export function dtapCases(device: string, keyboard: string) {
  const arms = [['wda', 'none'], ['wda', 'touch'], ['wda', 'pointer'], ['actions', 'none']]
  for (let i = 0; i < 32; i++) {
    const [mode, kind] = arms[i % 4]
    test(`dtap ${i}`, async (context) => {
      process.env.DTAP_MODE = mode
      let line: Record<string, unknown>
      try {
        const run = await jar(context)
          .page('load', 'hello brave new world')
          .page('listen', kind)
          .thumb.doubleTap(8)
          .run()
        line = {device, keyboard, i, mode, kind, sel: run.steps.at(-1)?.selectionAfter, dlog: (run.steps.at(-1)?.stateAfter as {dlog?: unknown})?.dlog}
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
