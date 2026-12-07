---
'thumbjar': major
---

feat!: replace thumbjar/testing with Vitest's startVitest and rename the iOS simulator variables

`thumbjar/testing` is gone. Where you called `runSuite` to run one test file inside another test, call Vitest's own `startVitest` and read the file's state from it:

```ts
// Before
import {runSuite} from 'thumbjar/testing'

const result = await runSuite({root, file: 'fixtures/kyou.ts', setupFiles: []})
expect(result.file).toBe('failed')

// After
import {startVitest} from 'vitest/node'

const exitCode = process.exitCode
const vitest = await startVitest('test', [], {
  root,
  config: false,
  watch: false,
  include: ['fixtures/kyou.ts'],
  reporters: [],
})
const [testModule] = vitest.state.getTestModules()
const state = testModule!.state()
await vitest.close()
// A failing inner run sets this process's exit code, which would fail the outer run too.
process.exitCode = exitCode
expect(state).toBe('failed')
```

The iOS simulator is selected with `THUMBJAR_IOS_UDID` and `THUMBJAR_IOS_VERSION`. Rename `UDID` to `THUMBJAR_IOS_UDID` and `IOS_VERSION` to `THUMBJAR_IOS_VERSION` where you set them; thumbjar ignores the old names.

`thumbjar --help` prints the usage and exits 0.
