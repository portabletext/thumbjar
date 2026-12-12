import {inject, type TestContext} from 'vitest'
import {pagePort, pageUrl} from '../device/page-url.ts'
import {driveSteps} from '../driver.ts'
import {resolveKeyboard} from '../keyboard.ts'
import type {ResolvedRunOptions, Run, Step} from '../steps.ts'
import type {} from './context.ts'

/**
 * Drive `steps` for the test `context` belongs to, on the device, keyboard, page and out directory `jarProject`
 * provides. `driveSteps` says how a call runs and ends.
 *
 * `context` is the context Vitest passes to the test. Only the context's shape is checked, so the context of
 * another test makes that test the owner of the call. `test.each` passes no context, `test.for` does.
 */
export async function runSteps(
  context: TestContext,
  steps: Step[],
): Promise<Run> {
  const thumbjar = inject('thumbjar')
  if (thumbjar === undefined) {
    throw new Error(
      '`jar(context).run()` needs `thumbjar` in the provided context; define the project with `jarProject`.',
    )
  }
  const out = inject('thumbjarOutDir')
  if (out === undefined) {
    throw new Error(
      "`jar(context).run()` needs the out directory thumbjar's global setup provides; define the project with `jarProject`.",
    )
  }
  const resolved: ResolvedRunOptions = {
    url: pageUrl(thumbjar.page, pagePort()),
    ...(thumbjar.device === 'ios'
      ? {keyboard: thumbjar.keyboard}
      : resolveKeyboard(thumbjar.keyboard, thumbjar.layout)),
    steps,
    out,
  }
  return await driveSteps(
    context,
    thumbjar.device,
    resolved,
    inject('thumbjarKeys'),
  )
}
