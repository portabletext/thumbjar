# Writing thumbjar tests

A thumbjar test has three parts: a page that calls `connectJar`, a device project in the Vitest config, and a test file whose tests run a `jar(context)` chain. Full docs: `docs/page.md`, `docs/vitest.md` and `docs/cases.md` in the thumbjar repo at the installed version's tag.

## The device project

`jarProject` from `thumbjar/vitest` returns a Vitest project. Add it to `test.projects`.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        keyboard: 'ja-JP',
        page: 'dist/editor.html',
        include: ['tests/ja-JP.test.ts'],
      }),
    ],
  },
})
```

- `keyboard`: a regional BCP-47 tag such as `ja-JP`, `en-US` or `ru-RU`. Set `layout` to a layout name shown in Gboard settings if needed. Japanese uses the romaji QWERTY layout, and other Japanese layouts are not supported.
- `page`: the built page file, relative to the config's root. Build it before you run.
- `include`: the device test files. `thumbjar run` needs exactly one device project to include the file it runs.
- `device`: `'android'` (default) or `'ios'`. `thumbjar run` only runs Android projects.
- `name`: the project name. The default is the keyboard tag, such as `en-US`. On Android, a layout name adds a suffix, as in `en-US-Dvorak`. Japanese Android projects use the keyboard tag alone. On iOS, the default has an `ios-` prefix, as in `ios-ja-JP`.

Add your own setup files with Vitest's `mergeConfig(jarProject({…}), {test: {setupFiles: ['tests/setup.ts']}})`. They run after thumbjar's.

The project sets `retry: 0`, runs one file at a time, and gives tests a 661-second timeout on Android. Don't add `retry`: a failed assertion is a result about the page. Each driver call writes its artifacts to `out/<project name>/<test name>/<n>/` under the project root.

## The page

The page under test connects its field with `connectJar` from `thumbjar/page`. Bundle it into the page you serve.

```ts
import {connectJar} from 'thumbjar/page'

const field = document.querySelector<HTMLElement>('[contenteditable]')!

connectJar({
  field,
  getText: () => field.textContent,
  actions: {
    load: (text) => {
      field.textContent = String(text)
      getSelection()?.selectAllChildren(field)
      getSelection()?.collapseToEnd()
    },
  },
})
```

- `field` is the element to type into: a `textarea`, a text `input` or a `contenteditable` element.
- `getText` returns the text tests assert on, a string or `null`. Read it from the editor's model when it has one.
- `getState` (optional) returns more JSON-serializable state, such as the editor's document. It shows up as `run.state`.
- `actions` (optional) maps names to handlers that `page` steps await. A step without `args` passes `null`. `load` above is just a name.

`connectJar` returns `disconnect`. In a component, return it from the effect that mounts the editor. Connecting again before `disconnect` throws `this page is already connected to the jar`.

Set up the field, then leave it to the keyboard. A page that writes the field's value back from its own state on every input, as a React `value` prop does, restarts Gboard's composition.

## jar(context)

```ts
import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('kyou converts to 今日', async (context) => {
  const run = await jar(context).thumb.keys('kyou').pick('今日').run()

  expect(run.text).toEqual('今日')
})
```

Pass the test's Vitest `context`. For parameterized tests use `test.for`, which passes it; `test.each` does not. End every chain with `.run()` and await it: a chain the test never runs fails the test. Each method returns the same chain, so start each case with its own `jar(context)`.

### Steps

Page side: `.page(name, args?)`, `.thumb`, `.steps(list)`, `.run()`. Finger side (after `.thumb`):

- `.keys(letters)` taps letter keys named by lowercase `a`–`z`. On `ja`, pass romaji such as `kyou`. Gboard decides capitals.
- `.pick(candidate)` directly after `.keys` taps that conversion candidate; the step fails if the keyboard doesn't offer it. `.space()` directly after `.keys` taps Space. Without either, the word stays open (Android only).
- `.type(text)` types text in the case given, with no commit. On `en`: letters, digits, space and the symbols on Gboard's symbol page. On `ja`: no letters, but digits, space and the symbols of the number pad and the 記号 panel. Check `docs/cases.md` for the exact character sets.
- `.enter()` taps the action key.
- `.backspace(times = 1)` taps Delete.
- `.page(name, args?)` awaits a page action and goes back to the page side. `args` must be JSON. Unknown actions and handlers that throw fail the test file; they are page exceptions, never retried.

`.steps(list)` appends `Step` data: `{type: 'compose', letters, commit}` with `commit` `{candidate}`, `'space'` or `'none'`, `{type: 'type', text}`, `{type: 'enter'}`, `{type: 'backspace', times?}` and `{type: 'page', name, args?}`.

Before touching the device, `.run()` checks it can drive every step. If it cannot, it skips the test with a note naming each step and why. Read that note; don't treat a skip as a pass.

There is no starting-text option. Type the text, create it in the page when it loads, or load it with `.page('load', text)`. A load step is `run.steps[0]`; the typing starts at `run.steps[1]`.

## Assertions

`.run()` returns a `Run`:

- `text`, `selection` (grapheme clusters, or `null` outside the field) and `state` after the last step.
- `events`: every recorded `beforeinput`, `input` and composition event from the first step on.
- `steps`: one record per step, with `type`, `status` (`'done'`, `'failed'`, `'skipped'`), `reason`, `textAfter`, `selectionAfter`, `focusedAfter`, `stateAfter`, `events` and `keys`.

Assert on what the editor ended with: `run.text`, `run.state`, a step's `textAfter`, or its `events`. Chrome may end a plain `contenteditable` with a non-breaking space; normalise it or use `toBeOneOf` rather than loosening the check further.

When a step of the final attempt threw, `.run()` rejects with an error listing every step's status, reason and `textAfter`. Assertions are never retried; the driver retries only some of its own faults (see `docs/cases.md`, "Retries").

To assert that a page bug is caught, use `test.fails`. thumbjar's setup file fails the file if such a test made no driver call or its run ended on a driver fault, inconclusive or device offline, so infrastructure can't pass as the expected failure.

## Tests per file

`thumbjar run` asks Vitest which tests the file has and gives the test stage 661 seconds for each, so `test.for` tables, loops and `describe` blocks need nothing extra. Collecting imports the file, running its setup files and top-level code before thumbjar prepares the device or serves the page, so put work that needs the device or the page in hooks such as `beforeAll`. A file Vitest collects no test from, or cannot import, fails `thumbjar run` before it boots or prepares the device with `PREP FAILED: find the device project of <file> in <config>:` and Vitest's reason.
