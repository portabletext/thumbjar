# Configuring Vitest

`jarProject` from `thumbjar/vitest` returns a Vitest project for device tests. Add it to `test.projects`.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        keyboard: 'en-US',
        page: 'dist/editor.html',
        include: ['tests/*.test.ts'],
      }),
    ],
  },
})
```

## Options

- `keyboard` is a regional BCP-47 tag such as `ja-JP` or `en-US`. On Android, set `layout` to a name shown in Gboard settings to use a specific layout. Japanese uses the romaji QWERTY layout, and other Japanese layouts are not supported.
- `page` is the built page file, relative to the config's root. thumbjar serves its directory, and global setup fetches it before any test runs.
- `include` lists the device test files.
- `device` is `'android'` or `'ios'`. It defaults to `'android'`. See [ios.md](ios.md).
- `name` is the project name. It defaults to the keyboard tag, prefixed with `ios-` on iOS, with `-<layout>` appended when a layout is used. Set distinct names for projects that would otherwise share a name.

To add your own setup files, merge them in with Vitest's `mergeConfig`. They run after thumbjar's.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig, mergeConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      mergeConfig(
        jarProject({
          keyboard: 'en-US',
          page: 'dist/editor.html',
          include: ['tests/*.test.ts'],
        }),
        {test: {setupFiles: ['tests/setup.ts']}},
      ),
    ],
  },
})
```

## What the project sets

Each driver call writes its artifacts to its own directory, `{project root}/out/<project name>/<test name>/<n>/`. See [running.md](running.md#artifacts).

The project uses the Node environment and runs one file at a time. It sets `retry: 0`, because a failed assertion is a result about your page. On Android the driver retries some of its own faults. See [cases.md](cases.md#retries). On Android the test and hook timeouts are 661 seconds, which covers the worst case of one `jar(context).run()`. On iOS they are 1500 seconds, which leaves room for the first WebDriverAgent launch.

## Global setup

Before any test runs, global setup checks:

- On Android, `adb get-state` must report a device. On iOS, the `webdriverio` package must resolve and an Appium server must answer on port 4723.
- The project's `page` must answer with HTTP 200.

If either check fails, the run fails at once with a message instead of failing in every test. The setup is the default export of `thumbjar/vitest/global-setup`. `jarProject` wires it up for you.

## The setup file

thumbjar's setup file, `thumbjar/vitest/setup`, runs after each test file. It fails the file in these cases.

- An adb process outlived SIGKILL. It may have touched the device during later tests.
- The page threw while the driver typed.
- A `test.fails` test made no driver call, or its call ended on a driver fault, inconclusive, with the device offline, or without finishing.

The last rule exists because `test.fails` counts any error as the expected failure. An infrastructure error would otherwise pass as a page bug.

For a failed test, the setup file prints the keys the driver tapped and the events each step recorded. It writes the run's [verdict.json](running.md#verdictjson). It also appends the file's summary to `$GITHUB_STEP_SUMMARY`, when set.

## Testing that a test fails

To prove that a device test fails, or passes, against a page, run its file in a Vitest of its own with Vitest's `startVitest` and read the file's state, `'passed'` or `'failed'`. `include` is relative to `root`:

```ts
import {expect, test} from 'vitest'
import {startVitest} from 'vitest/node'

test('the kyou test fails against the broken page', async () => {
  const exitCode = process.exitCode
  const vitest = await startVitest('test', [], {
    root: import.meta.dirname,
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
})
```
