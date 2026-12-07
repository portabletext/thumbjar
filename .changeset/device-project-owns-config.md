---
'thumbjar': major
---

feat!: make the device project own keyboard and page configuration

The device project function, now `jarProject`, takes `keyboard` and `page` instead of `name`, `pageUrl`, `pageHint`, `outDir`, and `summaryFile`. `runOnDevice` takes only `steps` and an optional `page` override instead of `url` and `keyboard`. The project resolves both at test time from the provided context.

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
        keyboard: 'en',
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
await runOnDevice(context, {
  steps: [{type: 'enter'}],
})
```

- Project names are derived: `en`, `ja` for Android; `ios-en`, `ios-ja` for iOS.
- Artifacts go to `{project root}/out` unconditionally.
- A per-call `page` is a relative URL resolved against the project page; anything outside the page's directory throws before device work.
- The job summary is written to `GITHUB_STEP_SUMMARY` only.
- The page is opened on the port it is served on: `thumbjar run --port N` sets `THUMBJAR_PAGE_PORT` for the tests. Set it yourself when you run Vitest with `thumbjar serve --port N`.
