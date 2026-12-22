import {jar} from 'thumbjar/vitest'
import {test} from 'vitest'

test('focus probe', async (context) => {
  try {
    const run = await jar(context).page('noop').thumb.type('x').run()
    console.log('FOCUSPROBE ' + JSON.stringify({ok: true, text: run.text, steps: run.steps.map((s) => ({sel: s.selectionAfter, text: s.textAfter, state: s.stateAfter}))}))
  } catch (error) {
    console.log('FOCUSPROBE ' + JSON.stringify({ok: false, error: String(error).slice(0, 600)}))
  }
})
