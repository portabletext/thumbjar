# Writing thumbjar tests

A thumbjar test has three parts: a page that calls `recordInput`, a device project in the Vitest config, and a test file whose tests call `runOnDevice`. Full docs: `docs/page.md`, `docs/vitest.md` and `docs/cases.md` in the thumbjar repo at the installed version's tag.

## The device project

`jarProject` from `thumbjar/vitest` returns a Vitest project. Add it to `test.projects`.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        keyboard: 'ja',
        page: 'dist/editor.html',
        include: ['tests/ja.test.ts'],
      }),
    ],
  },
})
```

- `keyboard`: `'ja'` (Gboard's Japanese QWERTY layout) or `'en'`.
- `page`: the built page file, relative to the config's root. Build it before you run.
- `include`: the device test files. `thumbjar run` needs exactly one device project to include the file it runs.
- `device`: `'android'` (default) or `'ios'`. `thumbjar run` only runs Android projects.
- `name`: the project name. It defaults to the keyboard, prefixed `ios-` on iOS. Give two projects on the same keyboard their own names.

Add your own setup files with Vitest's `mergeConfig(jarProject({…}), {test: {setupFiles: ['tests/setup.ts']}})`. They run after thumbjar's.

The project sets `retry: 0`, runs one file at a time, and gives tests a 661-second timeout on Android. Don't add `retry`: a failed assertion is a result about the page. Each driver call writes its artifacts to `out/<project name>/<test name>/<n>/` under the project root.

## The page

The page under test calls `recordInput` from `thumbjar/page` once. Bundle it into the page you serve.

```ts
import {recordInput} from 'thumbjar/page'

const field = document.querySelector<HTMLElement>('[contenteditable]')!

recordInput({
  field,
  getText: () => field.textContent,
  actions: {
    load: (text) => {
      field.textContent = String(text)
      getSelection().selectAllChildren(field)
      getSelection().collapseToEnd()
    },
  },
})
```

- `getText` returns the text tests assert on, a string or `null`. Read it from the editor's model when it has one.
- `getState` (optional) returns more JSON-serializable state, such as the editor's document. It shows up as `run.state`.
- `actions` (optional) maps names to handlers that `page` steps await. thumbjar defines none; `load` above is just a name.
- `field` (optional) is the element to type into. Without it, the driver types into the first match of `TEXT_FIELD_SELECTOR`, exported from `thumbjar/page`.

Set up the field, then leave it to the keyboard. A page that writes the field's value back from its own state on every input, as a React `value` prop does, restarts Gboard's composition.

## runOnDevice

```ts
import {runOnDevice} from 'thumbjar'
import {expect, test} from 'vitest'

test('kyou converts to 今日', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
  })

  expect(run.text).toEqual('今日')
})
```

Pass the test's Vitest `context`. For parameterized tests use `test.for`, which passes it; `test.each` does not. The options are `steps` and an optional `page` override, resolved relative to the project's page URL.

### Steps

- `{type: 'compose', letters, commit?}` taps letter keys named by lowercase `a`–`z`. On `ja`, pass romaji such as `kyou`. Gboard decides capitals.
- `{type: 'compose', text, commit?}` types text in the case given. On `en`: letters, digits, space and the symbols on Gboard's symbol page. On `ja`: no letters, but digits, space and the symbols of the number pad and the 記号 panel. Check `docs/cases.md` for the exact character sets.
- `{type: 'enter'}` taps the action key.
- `{type: 'backspace', times?}` taps Delete, once by default.
- `{type: 'page', action, args?}` awaits a page action. `args` must be JSON. Unknown actions and handlers that throw fail the test file; they are page exceptions, never retried.

A compose step's `commit` is `'space'` (default), `'none'` (leave the composition open) or `{candidate: '今日'}` (tap that conversion candidate; the step fails if Gboard doesn't offer it).

Before touching the device, `runOnDevice` checks it can drive every step. If it cannot, it skips the test with a note naming each step and why. Read that note; don't treat a skip as a pass.

There is no starting-text option. Type the text, create it in the page when it loads, or load it with a `page` step. A load step is `run.steps[0]`; the typing starts at `run.steps[1]`.

## Assertions

`runOnDevice` returns a `Run`:

- `text`, `selection` (grapheme clusters, or `null` outside the field) and `state` after the last step.
- `events`: every recorded `beforeinput`, `input` and composition event from the first step on.
- `steps`: one `StepRecord` per step, with `type`, `status` (`'done'`, `'failed'`, `'skipped'`), `reason`, `textAfter`, `selectionAfter`, `focusedAfter`, `stateAfter`, `events` and `keys`.

Assert on what the editor ended with: `run.text`, `run.state`, a step's `textAfter`, or its `events`. Chrome may end a plain `contenteditable` with a non-breaking space; normalise it or use `toBeOneOf` rather than loosening the check further.

When a step of the final attempt threw, `runOnDevice` rejects with an error listing every step's status, reason and `textAfter`. Assertions are never retried; the driver retries only some of its own faults (see `docs/cases.md`, "Retries").

To assert that a page bug is caught, use `test.fails`. thumbjar's setup file fails the file if such a test made no driver call or its call ended on a driver fault, inconclusive or device offline, so infrastructure can't pass as the expected failure.

## The test count rule

`thumbjar run` caps the test stage by the number of tests in the file. It counts lines that start with `test(` or `test.fails(` (`countDeviceTests` from `thumbjar/vitest`). When that does not match what Vitest collects, as with `test.for`, `describe` blocks with indented tests, or tests generated in a loop, declare the total, skipped tests included, on a line of its own:

```ts
// thumbjar-test-count: 13
```

The number must be 1 or more. Keep a collection test that checks the declaration against the count Vitest collects. A file where neither finds a test fails `thumbjar run` before the tests (`PREP FAILED: read the test stage timeout for <file>`), and too low a count gives the test stage too short a cap.
