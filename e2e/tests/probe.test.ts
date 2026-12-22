import {jar} from 'thumbjar/vitest'
import {test} from 'vitest'

test(`stretch probe arm ${process.env.PROBE_ARM}`, async (context) => {
  try {
    const run = await jar(context).thumb.type('ab').run()
    console.log('PROBE-RESULT ' + JSON.stringify({arm: process.env.PROBE_ARM, ok: true, text: run.text, state: run.steps.at(-1)?.stateAfter}))
  } catch (error) {
    console.log('PROBE-RESULT ' + JSON.stringify({arm: process.env.PROBE_ARM, ok: false, error: String(error).slice(0, 400)}))
  }
})
