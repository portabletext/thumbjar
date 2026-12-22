# Configuring Vitest

`jarProject` from `thumbjar/vitest` returns a Vitest project for device tests. Add one project per platform, form and keyboard to `test.projects`.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        include: ['tests/android/ja-JP.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
        include: ['tests/ios/ja-JP.test.ts'],
      }),
    ],
  },
})
```

Each test file belongs to one device project, which sets the test timeouts and the setup files its cases need. The device, keyboard and page themselves come from `thumbjar run --device`, `--form`, `--keyboard`, `--layout` and `--page`. The project's `device`, `form`, `keyboard` and `layout` say which keyboard its test files are written for, and its global setup fails before any test when the run prepared another (see [Global setup](#global-setup)).

## Reusing a script

Import the [script's steps](cases.md#without-vitest) into a JavaScript test in a matching `ja-JP` project. For an initially empty editor whose `getText()` reads the model at commit:

```js
import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'
import {steps} from './interaction.mjs'

test('commits 今日', async (context) => {
  const run = await jar(context).steps(steps).run()
  expect(run.text).toBe('今日')
})
```

If you need to wait for persistence, check an editor-specific condition. Set [`timeline: true`](page.md#recording-a-timeline) on the page to inspect a failed call, not in `jarProject`. The [recording](running.md#reading-a-timeline) doesn't change what `test.fails` can expect.

## Options

| Option     | Android (`device: 'android'`)                                                    | iOS (`device: 'ios'`)                                                                 |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `form`     | Not accepted.                                                                    | `'phone'` (default) or `'tablet'` (iPad Pro 11-inch, portrait; landscape is refused). |
| `keyboard` | Any regional BCP-47 tag Gboard offers (`ja-JP`, `en-US`, `ru-RU`, …).            | `en-US` or, on phone only, `ja-JP`.                                                   |
| `layout`   | Optional layout name shown in Gboard settings. Japanese uses romaji QWERTY only. | Not accepted.                                                                         |
| `include`  | Glob list of test files for this project.                                        | Same.                                                                                 |
| `name`     | Defaults to `<keyboard>` (or `<keyboard>-<layout>`).                             | Defaults to `ios-<keyboard>` or `ios-tablet-en-US`.                                   |

For `form: 'tablet'`, run `npx thumbjar setup ios --tablet`, then use `--device ios --form tablet --keyboard en-US` and `vitest run --project ios-tablet-en-US`. If set, `THUMBJAR_IOS_UDID` must match the requested form. Run one simulator at a time.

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
          include: ['tests/*.test.ts'],
        }),
        {test: {setupFiles: ['tests/setup.ts']}},
      ),
    ],
  },
})
```

## Reading the project's device

A test file reads its project's device, keyboard and iOS form or Android layout with `jarTarget()` from `thumbjar/vitest`, to pick `test.fails`, `test.skip` or an expected value per platform. Call it at the top of a test file, while Vitest collects it, or inside a test. Importing `thumbjar/vitest` reads nothing, so it is safe in a config file.

```ts
import {jar, jarTarget} from 'thumbjar/vitest'
import {expect, test} from 'vitest'

// Fails on the iOS keyboard, a known bug there.
const enterTest = jarTarget().device === 'ios' ? test.fails : test

enterTest('types two words', async (context) => {
  const {text} = await jar(context).thumb.type('hello world').run()
  expect(text).toBe('hello world')
})
```

It returns `{device: 'android', keyboard, layout?}` or `{device: 'ios', form, keyboard}`, typed so that checking `device` narrows it: `layout` exists only on Android, and only when the project set one. `keyboard` is the regional tag, such as `en-US`.

The values are the project's metadata in the provided context. Once thumbjar's global setup has passed, they match what `thumbjar run` prepared. The iOS form is checked against the simulator device type. For the exact model, read `ranOn.model` in the verdict.

`jarTarget()` throws when called outside a test file (in a config file or global setup), and when the project's metadata is missing or is not one this thumbjar supports (not an object, an unknown version or device, an invalid form, keyboard or layout). It replaces a `provide` of your own in the config and an `inject` of it in the test.

## What the project sets

`jarProject` configures the Node environment, `fileParallelism: false` (one file at a time) and `retry: 0` (a failed assertion is a result about your page; see [cases.md](cases.md#retries) for Android driver retries).

| Setting                         | Android                                                                           | iOS                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `testTimeout` and `hookTimeout` | `661_000` ms (661 s, worst case of one `jar(context).run()`).                     | `1_500_000` ms (1500 s, covers a cold WebDriverAgent build and launch). |
| Artifact directory              | `out/<project name>/<test name>/<n>/` under the directory `thumbjar run` runs in. | Same. See [running.md](running.md#artifacts).                           |

## Global setup

Before any test runs, `jarProject`'s global setup checks that the command runs under `thumbjar run` and that the device, form, keyboard and layout the run prepared are the project's own. When there is no run, or the two differ, it fails before any test, naming both and the `thumbjar run` line to use:

```
This project types ja-JP on android, but `thumbjar run` prepared en-US on android. Start your command with `thumbjar run --device android --keyboard ja-JP --page <file.html> -- <command>`.
```

It checks nothing else: `thumbjar run` has booted the device, started Appium on iOS, served the page and checked it answers before it starts your command: HTTP 200 for a `--page` it serves, any status below 400 without following a redirect for a `--url` (see [running.md](running.md#thumbjar-run)). The global setup then gives test workers the run's `out/` directory, whose records and `verdict.json` it leaves alone, so a command that runs Vitest twice or calls `openJar` first keeps every record of the attempt.

The device a chain types on does not come from here. `thumbjar run` writes the device it prepared to `out/thumbjar-session.json` and names it to the command it starts, and `jar(context)` reads that file for the device, the keyboard, the page and the keyboard map (see [cases.md](cases.md#keyboard-maps) and [running.md](running.md#the-device-session)).

## The setup file

`jarProject` adds a setup file of its own, which runs in `afterAll` after each test file. It:

- prints the keys sent and page events recorded for each failed test;
- appends one line per test to `out/tests.jsonl`: its name, file, state, `test.fails`, duration, first error, the ids of the device calls it made and any declared expectation;
- fails the file when an `adb` process outlived `SIGKILL` (Android) or when the page threw while the driver typed, unless a `test.fails` test expected that exception (see [Expecting a page exception](#expecting-a-page-exception));
- fails the file when a `test.fails` test left an unrun or unawaited `jar(context)` chain, made no driver call, or ended inconclusive, with the device offline, on a driver fault or without finishing (`test.fails` accepts any error as expected, so this stops infrastructure errors from passing as page bugs);
- fails the file for an unaccepted `conversion-row-gone` or `composition-split` call in any test, and for an unmet declaration, even if the test caught the rejection, skipped or passed under `test.fails` on another error.

## Expecting a failure

For new code use `expectFailure(context, failure)` from `thumbjar/vitest`. It returns a `Jar` like `jar(context)`. Pass exactly one `FailureExpectation`:

- `{kind: 'composition-split'}` for a second recorded `compositionstart` after a page step without a recorded `compositionend` for the open reading.
- `{kind: 'conversion-row-gone'}` for [a missing conversion row](#expecting-the-conversion-row-to-disappear). `expectConversionRowGone(context)` remains equivalent.
- `{kind: 'page-exception', message: /removeChild/}` for [a matching page exception](#expecting-a-page-exception). `expectPageException(context, /removeChild/)` remains equivalent.

```ts
import {expectFailure} from 'thumbjar/vitest'
import {test} from 'vitest'

test.fails('Continuing a reading after wrapping it in bold', async (context) => {
  await expectFailure(context, {kind: 'composition-split'})
    .page('load', 'foo')
    .thumb.keys('kyo')
    .page('wrapComposing')
    .thumb.keys('u')
    .pick('今日')
    .run()
})
```

On Android Gboard `ja-JP`, the first `.keys()` leaves `きょ` open. After one or more page steps the caret must still be at the end of that reading. Here the next step records a new start there and an update `う`. The focused field must contain the previous text with that update inserted at the caret. The final complete Japanese keyboard read must show the conversion row without `今日`. A successful pick always wins. This signature can indicate a page failure; it does not establish the cause or the keyboard's internal state.

Use one declaration across all helpers in a `test.fails` test, without `retry` or `repeats`. Await `.run()` last and let it reject. Another kind never matches, including a page exception recorded during cleanup. A completed call is an unexpected pass. The [rules for skips and unfinished calls](#expecting-a-page-exception) apply to all three kinds. The iOS driver cannot leave a reading open across a page step, so this chain skips (`not run`). On a supported iOS chain a missing candidate remains a driver fault.

## Expecting a page exception

A known bug can make the page throw while the driver types. To pin it, declare the exception in a `test.fails` test with `expectPageException` or `expectFailure(context, {kind: 'page-exception', …})`. The setup rules after this example also apply to `{kind: 'conversion-row-gone'}` and `{kind: 'composition-split'}`:

```ts
import {expectPageException} from 'thumbjar/vitest'
import {test} from 'vitest'

test.fails('Enter in an empty list item', async (context) => {
  await expectPageException(context, /NotFoundError.*removeChild/)
    .page('load', '')
    .thumb.enter()
    .run()
})
```

`expectPageException(context, message)` takes a RegExp and builds the same chain as `jar(context)`. `.run()` rejects with the call's original error, which is usually the page's exception but can be another, such as a tap error, when the exception was found only after it. The helper does not read the rejection. It matches the page exception recorded for the call; let the rejection propagate, so `test.fails` counts it. The test is an expected failure when that call ends on a recorded page exception whose text matches `message`. The text is what `verdict.json` gives as `reason` for a failed run, such as ``Uncaught in `…`: NotFoundError: Failed to execute 'removeChild' on 'Node'…``: where the page threw, then the error's name and message. The verdict and the job summary show it for the expected failure too.

When the bug is fixed, the call completes and the test body passes. Vitest fails a `test.fails` test whose body passes, and the verdict lists it as `failed`. Remove `.fails` and assert on what the page should do.

The setup file fails the test file for a declaration of any kind when:

- the call did not end on the declared kind, such as a page exception that does not match, or a call that ended without one: a driver fault, an inconclusive call or a timeout;
- the test caught the exception and made another call, or caught it and passed;
- the call had not finished when the test ended, such as one a timeout cut off: it stays rejected even if its cleanup finishes later;
- the call completed and the test then failed on something else, such as an assertion;
- the chain was never run with `.run()`, or what `.run()` returned was never awaited;
- a declaration was made more than once, including through different helpers, or in a test without `.fails`;
- the test runs more than once: a test that declares an expected failure must not use `retry` or `repeats`.

A skip does not undo these: a declared call that completed, or ended on a matching exception the test caught, still fails the file when the test then skips. Only a valid declaration whose call observed nothing is left undecided (`not run`): its chain never ran, or its call was skipped for a case the keyboard cannot drive. The refusals above fail the file even when the test catches the error and skips.

Make the expected call the last awaited statement of the test, and match enough of the text to tell this exception from any other the page could throw. An undeclared page exception fails the file even under `test.fails`.

Every `jar(context).run()` call appends its own line to `out/calls.jsonl` as it settles. After your command exits, `thumbjar run` reads both files and writes [`out/verdict.json`](running.md#verdictjson) and the `$GITHUB_STEP_SUMMARY` table from them, so the verdict covers every worker of the run rather than one file at a time.

## Expecting the conversion row to disappear

On Japanese Gboard for Android, a page edit can leave the reading in the focused field with no `compositionend` event while the conversion row is no longer shown. To pin that result, use `expectConversionRowGone(context)` from `thumbjar/vitest`:

```ts
import {expectConversionRowGone} from 'thumbjar/vitest'
import {test} from 'vitest'

test.fails('Conversion after wrapping the reading in bold', async (context) => {
  await expectConversionRowGone(context)
    .thumb.keys('kyou')
    .page('wrapComposing')
    .thumb.keys('')
    .pick('今日')
    .run()
})
```

Here `wrapComposing` is a page action that replaces the text node with the same text inside `<b>` and places the caret at its end. `.keys('')` adds no letters before the pick.

Only a `conversion-row-gone` call matches. The page must still record one open composition with the same reading. The last keyboard read and at least one earlier read of that scan must show the toolbar instead of the conversion row on a complete Japanese layout, with the field still focused. A visible row without the requested word remains a fault unless the [split signature](#expecting-a-failure) is recorded. Incomplete evidence remains a fault.

The [same declaration rules](#expecting-a-failure) apply. An unaccepted `conversion-row-gone` call fails the file in every test, even an ordinary test that catches the rejection. The verdict and the job summary count it as failed too.

## Migrating from 1.2.1

The examples below start from portabletext/editor's Android tests on 1.2.1.

### The Vitest config

Replace `deviceProject` with one `jarProject` per keyboard. The device, keyboard and page now come from `thumbjar run`, so `outDir`, `pageUrl`, `summaryFile` and `pageHint` go.

```ts
// Before
import {deviceProject} from 'thumbjar/vitest'

deviceProject({
  include: ['tests/*.test.ts'],
  outDir: fileURLToPath(new URL('android/out', import.meta.url)),
  pageUrl: 'http://localhost:8765/editor.html',
  summaryFile: process.env.GITHUB_STEP_SUMMARY,
  pageHint:
    'Build it with `pnpm --filter @portabletext/editor build:android` and serve it with `thumbjar serve`, see `android/README.md`.',
}),

// After
import {jarProject} from 'thumbjar/vitest'

jarProject({device: 'android', keyboard: 'ja-JP', include: ['tests/ja*.test.ts']}),
jarProject({device: 'android', keyboard: 'en-US', include: ['tests/en*.test.ts']}),
```

### The workflow

Replace the `android@v1` action with `thumbjar setup`, `thumbjar run` and your own upload step. `--keyboard` takes a regional tag, `ja-JP` or `en-US` instead of `ja` or `en`. `--page` names the built page file, and `thumbjar run` serves that file's directory. The diagnostics go to `out/` under the working directory. `thumbjar setup` installs the API 36 image, so `api-level` has no replacement.

```yaml
# Before
- name: Run on emulator
  uses: portabletext/thumbjar/android@v1
  with:
    test: ${{ matrix.suite.file }}
    keyboard: ${{ matrix.suite.lang }}
    working-directory: packages/editor/android
    page-dir: dist
    config: ../vitest.android.config.ts
    project: device
    out-dir: out
    artifact-name: android-ime-${{ steps.suite.outputs.name }}-api${{ matrix.api }}-${{ github.run_attempt }}
    api-level: ${{ matrix.api }}

# After, with `lang: ja-JP` or `lang: en-US` in the matrix
- run: npx thumbjar setup android --with-kvm
  working-directory: packages/editor/android
- name: Run on emulator
  working-directory: packages/editor/android
  run: >-
    npx thumbjar run --device android --keyboard ${{ matrix.suite.lang }}
    --page dist/editor.html
    -- vitest run --config ../vitest.android.config.ts --project ${{ matrix.suite.lang }}
    ${{ matrix.suite.file }}
- if: always()
  uses: actions/upload-artifact@v7
  with:
    name: android-ime-${{ steps.suite.outputs.name }}-api${{ matrix.api }}-${{ github.run_attempt }}
    path: packages/editor/android/out/
```

### Tests

Replace `runOnDevice` with a `jar(context)` chain from `thumbjar/vitest`. The keyboard and page come from the run. Starting text such as `prefix` becomes a page action the page defines. A file whose tests open different pages, like `plain.html` and `editor.html`, becomes one file per page, each run under its own `thumbjar run --page`.

```ts
// Before
import {runOnDevice} from 'thumbjar'

const run = await runOnDevice(context, {
  keyboard: 'ja',
  url: 'http://localhost:8765/editor.html',
  prefix: 'x',
  steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
})

// After
import {jar} from 'thumbjar/vitest'

const run = await jar(context)
  .page('load', 'x')
  .thumb.keys('kyou')
  .pick('今日')
  .run()
```

## Testing that a test fails

To prove that a device test catches a broken page, run its file in an inner Vitest with `startVitest` and check the module's state (`'passed'` or `'failed'`). The inner run loads your config from `root` and runs the file in its device project (here `ja-JP`, whose `include` must match the file), so `jarProject`'s adapter and timeouts apply. The outer test needs a timeout as long as a device test's, `661_000` ms on Android and `1_500_000` ms on iOS, because Vitest's 5000 ms default would fail it before the inner run finishes:

```ts
import {expect, test} from 'vitest'
import {startVitest} from 'vitest/node'

test(
  'the kyou test fails against the broken page',
  {timeout: 661_000},
  async () => {
    const exitCode = process.exitCode
    const vitest = await startVitest('test', ['fixtures/kyou.ts'], {
      root: import.meta.dirname,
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
  },
)
```
