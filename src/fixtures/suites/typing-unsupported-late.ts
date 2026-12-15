import {vi} from 'vitest'

// A case the keyboard cannot drive, raised once the driver had recorded the call and the call had done its
// device work. No backend raises one there: iOS checks the prepared map before Safari opens, and Gboard's
// search ends its call `skipped` rather than throwing past it, so an attempt that throws it stands in for
// one that would. The call's line stays the driver's own, with the state, the outcome and the artifacts of
// what it did, rather than the line of a case that never reached a device.
vi.mock(import('../../gboard/typing.ts'), async (importOriginal) => {
  const {UnsupportedStepsError} = await import('../../open-jar.ts')
  return {
    ...(await importOriginal()),
    runInChrome: () =>
      Promise.reject(
        new UnsupportedStepsError(
          'Gboard cannot drive step 1 (type): the keyboard said so after the call',
        ),
      ),
  }
})
