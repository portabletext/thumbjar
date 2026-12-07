---
'thumbjar': major
---

feat!: rename deviceProject to jarProject and keep each project's artifacts apart

Rename `deviceProject` to `jarProject` and the `DeviceProjectOptions` type to `JarProjectOptions`. The keyboard, page, include and device options are the same.

```ts
// Before
import {deviceProject} from 'thumbjar/vitest'

projects: [
  deviceProject({
    keyboard: 'ja-JP',
    page: 'dist/index.html',
    include: ['tests/ja.test.ts'],
  }),
]

// After
import {jarProject} from 'thumbjar/vitest'

projects: [
  jarProject({
    keyboard: 'ja-JP',
    page: 'dist/index.html',
    include: ['tests/ja.test.ts'],
  }),
]
```

The `setupFiles` option is gone. Add your own setup files with Vitest's `mergeConfig`. They still run after thumbjar's.

```ts
// Before
deviceProject({
  keyboard: 'en-US',
  page: 'dist/index.html',
  include: ['tests/*.test.ts'],
  setupFiles: ['tests/setup.ts'],
})

// After
import {mergeConfig} from 'vitest/config'

mergeConfig(
  jarProject({
    keyboard: 'en-US',
    page: 'dist/index.html',
    include: ['tests/*.test.ts'],
  }),
  {test: {setupFiles: ['tests/setup.ts']}},
)
```

`jarProject` takes an optional `name`. Without it, the project is named after its keyboard tag (`en-US`, `ja-JP`, `ios-en-US`, `ios-ja-JP`), so two projects on the same keyboard, for two pages for instance, each need a `name`.

Each `jar(context).run()` now writes its files to a directory of its own, `out/<project>/<test name>/<n>/`, numbered from 1, instead of `out/<keyboard>-<test name>*`. Two projects with tests of the same name, and two runs in one test, no longer overwrite each other's files. If you collect artifacts by name, read the paths from the `artifacts` of each test in `out/verdict.json`, such as `ja-JP/kyou-converts/1/kyou-converts.json`.
