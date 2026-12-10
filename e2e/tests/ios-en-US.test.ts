import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {jar} from 'thumbjar'
import {expect, inject, test} from 'vitest'

// "the" is a word the iOS keyboard's autocorrect leaves alone. The keyboard starts with Shift on even after
// loaded text, because it reads the field's text only on a native selection change, so it types "The".

test('Scenario: Typing the after existing text', async (context) => {
  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('the')
    .space()
    .run()

  // Safari keeps a space typed into a plain `contenteditable` as a non-breaking one until text follows it.
  expect(run.text?.replaceAll(' ', ' ')).toEqual('xThe ')
})

test('Scenario: The simulator still holds the keyboards the run set up', () => {
  const file = join(inject('thumbjarOutDir') ?? 'out', 'sim.txt')
  // `thumbjar run` writes sim.txt once it has read the keyboard list back off the booted simulator, and fails
  // the run before any test when iOS rewrote it. A plain `vitest run` prepares no simulator and writes none.
  const sim = existsSync(file)
    ? readFileSync(file, 'utf8').split('\n')
    : [`${file} is not there, so this was not a \`thumbjar run\``]

  expect(sim).toContain('settled yes')
})
