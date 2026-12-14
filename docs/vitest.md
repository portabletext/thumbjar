# Configuring Vitest

`jarProject` from `thumbjar/vitest` returns a Vitest project for device tests. Add one project per platform and keyboard to `test.projects`.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        page: 'dist/editor.html',
        include: ['tests/android/ja-JP.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
        page: 'dist/editor.html',
        include: ['tests/ios/ja-JP.test.ts'],
      }),
    ],
  },
})
```

Each test file belongs to one device project, which sets the test timeouts and the setup files its cases need. The device and keyboard themselves come from `thumbjar run --device` and `--keyboard`; keep the project's `device`, `keyboard` and `page` the same, so a test file says which keyboard it is written for.

## Options

| Option     | Android (`device: 'android'`)                                                    | iOS (`device: 'ios'`)         |
| ---------- | -------------------------------------------------------------------------------- | ----------------------------- |
| `keyboard` | Any regional BCP-47 tag Gboard offers (`ja-JP`, `en-US`, `ru-RU`, …).            | `en-US` or `ja-JP`.           |
| `layout`   | Optional layout name shown in Gboard settings. Japanese uses romaji QWERTY only. | Not accepted.                 |
| `page`     | Built page file relative to the Vitest config's root.                            | Same.                         |
| `include`  | Glob list of test files for this project.                                        | Same.                         |
| `name`     | Defaults to `<keyboard>` (or `<keyboard>-<layout>`).                             | Defaults to `ios-<keyboard>`. |

Set distinct `name` values when two projects would otherwise share a default name.

To add setup files of your own, merge them with Vitest's `mergeConfig`. They run after thumbjar's setup file.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig, mergeConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      mergeConfig(
        jarProject({
          device: 'android',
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

`jarProject` configures the Node environment, `fileParallelism: false` (one file at a time) and `retry: 0` (a failed assertion is a result about your page; see [cases.md](cases.md#retries) for Android driver retries).

| Setting                         | Android                                                                                                                                           | iOS                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `testTimeout` and `hookTimeout` | `661_000` ms (661 s, worst case of one `jar(context).run()`).                                                                                     | `1_500_000` ms (1500 s, covers a cold WebDriverAgent build and launch). |
| Artifact directory              | `out/<project name>/<test name>/<n>/` under the directory `thumbjar run` runs in. Vitest started on its own writes under the Vitest root instead. | Same. See [running.md](running.md#artifacts).                           |

## Global setup

`jarProject` wires `thumbjar/vitest/global-setup` as the project's global setup. Before any test runs, it:

1. Provides the `out/` path to test workers: the run's own when `thumbjar run` started the command, whose records and `verdict.json` it leaves alone, so a command that runs Vitest twice or calls `openJar` first keeps every record of the attempt. Vitest started on its own writes to `out/` under the Vitest root, and there the global setup removes any `verdict.json`, `calls.jsonl` and `tests.jsonl` an earlier run left.
2. Checks device readiness: on Android, that `adb get-state` returns `device`; on iOS, that the optional `webdriverio` peer dependency resolves and an Appium server answers `http://127.0.0.1:4723/status`.
3. Fetches the project's `page` URL and checks for HTTP 200.

If any check fails, the run fails before any test starts.

The device a chain types on does not come from here. `thumbjar run` writes the device it prepared to `out/thumbjar-session.json` and names it to the command it starts, and `jar(context)` reads that file for the device, the keyboard, the page and the keyboard map (see [cases.md](cases.md#keyboard-maps) and [running.md](running.md#the-device-session)). Vitest started without `thumbjar run` has no session, and every chain fails saying so.

## The setup file

`jarProject` adds `thumbjar/vitest/setup`, which runs in `afterAll` after each test file. It:

- prints the keys sent and page events recorded for each failed test;
- appends one line per test to `out/tests.jsonl`: its name, file, state, `test.fails`, duration, first error and the ids of the device calls it made;
- fails the file when an `adb` process outlived `SIGKILL` (Android) or when the page threw while the driver typed;
- fails the file when a `test.fails` test left an unrun or unawaited `jar(context)` chain, made no driver call, or ended inconclusive, with the device offline, on a driver fault or without finishing (`test.fails` accepts any error as expected, so this stops infrastructure errors from passing as page bugs).

Every `jar(context).run()` call appends its own line to `out/calls.jsonl` as it settles. After your command exits, `thumbjar run` reads both files and writes [`out/verdict.json`](running.md#verdictjson) and the `$GITHUB_STEP_SUMMARY` table from them, so the verdict covers every worker of the run rather than one file at a time.

## Testing that a test fails

To prove that a device test catches a broken page, run its file in an inner Vitest with `startVitest` and check the module's state (`'passed'` or `'failed'`). `include` is relative to `root`:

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
