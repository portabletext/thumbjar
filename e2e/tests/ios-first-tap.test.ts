import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

// Scratch first-tap diagnostics for the iOS ladder's rung 3: not for merge.
//
// The smallest test that still asks rung 3's question. `jar(context).run()` opens the session, loads the
// page, taps the field and waits for the keyboard before it runs any step, so a chain with no steps at all
// is one tap on the field and nothing else: no typing, no key map, no autocorrect. The tap failing to bring
// the keyboard up is what fails this run, inside the driver, which is the failure rung 3 is after; the
// boundary the chain reads after it is the empty field with the caret in it.

test('Scenario: One tap on the field focuses it', async (context) => {
  const run = await jar(context).run()

  expect(run.steps).toEqual([])
  expect(run.text).toEqual('')
  expect(run.selection).toEqual({anchor: 0, focus: 0})
})
