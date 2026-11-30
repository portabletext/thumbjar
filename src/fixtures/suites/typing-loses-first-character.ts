import {vi} from 'vitest'

vi.mock(import('../../gboard/typing.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  // The page's `load` action sets the text a leading page step passes.
  runInChrome: (
    _name: unknown,
    {steps}: {steps: Array<{type: string; args?: unknown}>},
  ) =>
    Promise.resolve({
      steps: [],
      selection: null,
      events: [],
      text: `${steps[0]?.type === 'page' ? String(steps[0].args) : ''}ｋ用今日`,
    }),
  dumpFailure: async () => {},
  closeChrome: async () => {},
}))
