import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'
import {SPECIMEN_TEST} from './run-specimen.ts'

// Not part of any row's project: `run-specimen.ts` runs this file in a child `vitest run` of its own, on the
// device the row prepared, and expects it to fail its file. The test catches the refusal and passes, so
// only thumbjar's gate, which fails a file whose call ended as a mistake in the case, can fail the file.

test(SPECIMEN_TEST, async (context) => {
  const error = await jar(context)
    .page('select', 'hello world')
    .thumb.tapCaret()
    .run()
    .then(
      () => undefined,
      (caught: unknown) => caught,
    )

  expect(String((error as Error | undefined)?.message)).toContain(
    'text is selected',
  )
})
