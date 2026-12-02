# Configuring Vitest

`deviceProject` from `thumbjar/vitest` returns a Vitest project for device tests. Add it to `test.projects`.

```ts
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      deviceProject({
        keyboard: 'en',
        page: 'dist/editor.html',
        include: ['tests/*.test.ts'],
      }),
    ],
  },
})
```

## Options

- `keyboard` is `'ja'` for Gboard's Japanese QWERTY layout or `'en'` for English.
- `page` is the built page file, relative to the config's root. thumbjar serves its directory, and global setup fetches it before any test runs.
- `include` lists the device test files.
- `device` is `'android'` or `'ios'`. It defaults to `'android'`. See [ios.md](ios.md).
- `setupFiles` adds your own setup files. They run after thumbjar's.

## What the project sets

The project name is derived from the keyboard and device: `en` or `ja` for Android, `ios-en` or `ios-ja` for iOS. Artifacts go to `{project root}/out`.

The project uses the Node environment and runs one file at a time. It sets `retry: 0`, because a failed assertion is a result about your page. On Android the driver retries some of its own faults. See [cases.md](cases.md#retries). On Android the test and hook timeouts are 661 seconds, which covers the worst case of one `runOnDevice` call. On iOS they are 1200 seconds.

## Global setup

Before any test runs, global setup checks two things.

- On Android, `adb get-state` must report a device. On iOS, the `webdriverio` package must resolve and an Appium server must answer on port 4723.
- The project's `page` must answer with HTTP 200.

If either check fails, the run fails at once with a message instead of failing in every test. The setup is the default export of `thumbjar/vitest/global-setup`. `deviceProject` wires it up for you.

## The setup file

thumbjar's setup file, `thumbjar/vitest/setup`, runs after each test file. It fails the file in these cases.

- An adb process outlived SIGKILL. It may have touched the device during later tests.
- The page threw while the driver typed.
- A `test.fails` test made no driver call, or its call ended on a driver fault, inconclusive, with the device offline, or without finishing.

The last rule exists because `test.fails` counts any error as the expected failure. An infrastructure error would otherwise pass as a page bug.

For a failed test, the setup file prints the keys the driver tapped and the events each step recorded. It writes the run's [verdict.json](running.md#verdictjson). It also appends the file's summary to `$GITHUB_STEP_SUMMARY`, when set.

## runSuite

`runSuite` from `thumbjar/testing` runs one test file in a Vitest of its own, without reporters. It returns a `SuiteResult`: the file's outcome, its errors, and each test's state. A test skipped with a note also gets that note.

Use it for self-tests: tests that prove a device test fails, or passes, against a page.

- `root` is the root of the inner Vitest.
- `file` is the test file to run, relative to `root`.
- `setupFiles` lists setup files, relative to `root`.
- `provide` is optional. It sets the inner Vitest's `provide`, for example the `thumbjar` context a device project would give.
- `testTimeout` is optional. It defaults to 5000 ms.

```ts
import {runSuite} from 'thumbjar/testing'
import {expect, test} from 'vitest'

test('the kyou test fails against the broken page', async () => {
  const result = await runSuite({
    root: import.meta.dirname,
    file: 'fixtures/kyou.ts',
    setupFiles: [],
  })
  expect(result.file).toBe('failed')
})
```
