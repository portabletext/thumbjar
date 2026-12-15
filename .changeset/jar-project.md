---
'thumbjar': major
---

feat!: replace `deviceProject` with `jarProject`, which takes the device and keyboard

Rename `deviceProject` to `jarProject` and `DeviceProjectOptions` to `JarProjectOptions`. A project names its `device`, `'android'` or `'ios'`, and its `keyboard`, a regional tag such as `ja-JP` or `en-US`, which moves from each `runOnDevice` call to the project. Use one project per keyboard. `layout` names a Gboard layout.

```ts
// Before
import {deviceProject} from 'thumbjar/vitest'

deviceProject({
  include: ['tests/*.test.ts'],
  outDir: 'out',
  pageUrl: 'http://localhost:8765/editor.html',
  pageHint: 'Build the page and run `thumbjar serve dist` first.',
})

// After
import {jarProject} from 'thumbjar/vitest'

jarProject({
  device: 'android',
  keyboard: 'ja-JP',
  include: ['tests/ja.test.ts'],
})
jarProject({
  device: 'android',
  keyboard: 'en-US',
  include: ['tests/en.test.ts'],
})
```

`pageUrl`, `pageHint`, `outDir` and `summaryFile` are removed. Run the command under `thumbjar run`, which serves the page from `--page`, prepares the device and fails the run before any test when its device or keyboard is not the project's. The job summary goes to `GITHUB_STEP_SUMMARY`.

Without `name`, a project is named after its keyboard (`en-US`, `ja-JP`, `ios-en-US`), so two projects on one keyboard each need a `name`.

`setupFiles` is removed. Add your own with Vitest's `mergeConfig`; they still run after thumbjar's:

```ts
import {mergeConfig} from 'vitest/config'

mergeConfig(
  jarProject({
    device: 'android',
    keyboard: 'en-US',
    include: ['tests/*.test.ts'],
  }),
  {test: {setupFiles: ['tests/setup.ts']}},
)
```

Each `.run()` writes its files to `out/<project>/<test name>/<n>/` under the directory you start `thumbjar run` in, numbered from 1, in place of `out/<keyboard>-<test name>*`. If you collect artifacts by name, read the paths from the `artifacts` of each test in `out/verdict.json`, such as `ja-JP/kyou-converts/1/kyou-converts.json`. `THUMBJAR_OUT_DIR` is not read, and `thumbjar/vitest` no longer provides `thumbjarDevice`, `thumbjarPageUrl`, `thumbjarPageHint` or `thumbjarSummaryFile` to `inject`.
