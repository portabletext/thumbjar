---
'thumbjar': major
---

feat!: make the device project own keyboard and page configuration

`jarProject` now takes `keyboard` and `page` instead of `name`, `pageUrl`, `pageHint`, `outDir`, and `summaryFile`. A test no longer passes `url` and `keyboard`: the project resolves both at test time from the provided context, and every case in the project runs on the project's page.

To migrate:

```ts
// Before — vitest.config.ts
import {deviceProject} from 'thumbjar/vitest'

export default defineConfig({
  test: {
    projects: [
      deviceProject({
        name: 'en',
        pageUrl: 'http://localhost:8765/editor.html',
        include: ['tests/en.test.ts'],
      }),
    ],
  },
})

// After
import {jarProject} from 'thumbjar/vitest'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        keyboard: 'en-US',
        page: 'page/editor.html',
        include: ['tests/en.test.ts'],
      }),
    ],
  },
})
```

```ts
// Before — test file
await runOnDevice(context, {
  url: 'http://localhost:8765/editor.html',
  keyboard: 'en',
  steps: [{type: 'enter'}],
})

// After
await jar(context).thumb.enter().run()
```

- Project names are derived: `en-US`, `ja-JP` for Android; `ios-en-US`, `ios-ja-JP` for iOS.
- Artifacts go to the `out/` directory of the `thumbjar run` around the command, unconditionally.
- The job summary is written to `GITHUB_STEP_SUMMARY` only.
- The page is opened on the port it is served on: `thumbjar run --port N` sets `THUMBJAR_PAGE_PORT` for the tests. Set it yourself when you run Vitest with `thumbjar serve --port N`.
