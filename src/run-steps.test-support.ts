import type {TestContext} from 'vitest'
import {driveChain, UnsupportedStepsError} from './open-jar.ts'
import type {Run, Step} from './steps.ts'

/**
 * Drive `steps` for the test `context` belongs to, on the device, keyboard, page and out directory
 * `thumbjar run` prepared and named in `THUMBJAR_SESSION`. For thumbjar's own tests of the driver, which
 * assert on a list of steps rather than on the chain that builds one; a test file uses `jar(context)`.
 *
 * `context.skip` ends the call as the test's own skip, as `jar(context)` does with the note the core
 * carries, so a driver test reads the skip where it would see one.
 */
export function runSteps(context: TestContext, steps: Step[]): Promise<Run> {
  return driveChain({
    signal: context.signal,
    name: context.task.name,
    task: context.task,
    ended: (error: unknown) => {
      if (error instanceof UnsupportedStepsError) {
        context.skip(error.note)
      }
      throw error
    },
  })
    .chain.steps(steps)
    .run()
}
