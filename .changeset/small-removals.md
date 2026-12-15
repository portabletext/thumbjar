---
'thumbjar': major
---

feat!: replace `thumbjar/testing` with Vitest's `startVitest` and rename the iOS simulator variables

`thumbjar/testing` is removed. Where you called `runSuite` to run one test file inside another test, call Vitest's own `startVitest` and read the file's state from it. The inner run loads your config, so name the device project that includes the file, and give the outer test a timeout as long as a device test's (`661_000` ms on Android, `1_500_000` ms on iOS):

```ts
// Before
import {runSuite} from 'thumbjar/testing'

const result = await runSuite({root, file: 'fixtures/kyou.ts', setupFiles: []})
expect(result.file).toBe('failed')

// After
import {startVitest} from 'vitest/node'

// In a test declared with `{timeout: 661_000}`
const exitCode = process.exitCode
const vitest = await startVitest('test', ['fixtures/kyou.ts'], {
  root,
  watch: false,
  project: ['ja-JP'],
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
