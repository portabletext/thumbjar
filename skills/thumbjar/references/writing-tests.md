# Writing thumbjar tests

A thumbjar test has three parts: a page calling `connectJar`, a `jarProject` in Vitest config, and a test running a `jar(context)` chain. Full docs at the installed version's tag: `docs/page.md`, `docs/vitest.md`, `docs/cases.md` and `docs/ios.md`.

## Device project (`thumbjar/vitest`)

Add one `jarProject` per platform and keyboard in `test.projects`. The project sets the test timeouts and setup files its cases need. The device and keyboard `thumbjar run` prepares come from its `--device`, `--keyboard` and `--layout` flags; the project's global setup fails before any test when they differ from the project's, naming both.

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

- `device`: `'android'` or `'ios'`, matching `thumbjar run --device`. It sets the project's test timeouts.
- `keyboard`: regional BCP-47 tag. Android accepts any language Gboard offers (`en-US`, `ja-JP`, `ru-RU`, …) plus an optional Gboard `layout` (Japanese uses romaji QWERTY only). iOS accepts `en-US` or `ja-JP` and takes no `layout`.
- `include`: globs for this project's test files.
- `name`: defaults to `<keyboard>` (or `<keyboard>-<layout>`) on Android, `ios-<keyboard>` on iOS.

Merge custom setup files with `mergeConfig(jarProject({...}), {test: {setupFiles: ['tests/setup.ts']}})`. Never add `retry`: `jarProject` sets `retry: 0`, `fileParallelism: false`, and test/hook timeouts of 661 s on Android and 1500 s on iOS.

To vary a test by platform, read the project's device in the test file with `jarTarget()` from `thumbjar/vitest` instead of a `provide`/`inject` of your own: `const enterTest = jarTarget().device === 'ios' ? test.fails : test`. It works at the top of the file (collection time) and inside tests, and returns `{device: 'android', keyboard, layout?}` or `{device: 'ios', keyboard}`. The values are the project's metadata; once thumbjar's global setup has passed, they match what `thumbjar run` prepared. They say nothing about the physical device (OS version, model). It throws in a config file, and when the metadata is missing or not one this thumbjar supports.

## Page (`thumbjar/page`)

Bundle `connectJar` into the page under test:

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

- `field`: `textarea`, text `input` or `contenteditable`.
- `getText`: returns `string | null` (read from your editor's model when it has one).
- `getState` (optional): state as `Json`, returned as `run.state`. A value JSON cannot hold, such as a DOM `Selection`, is a compile error. Readonly values are fine; a value typed by an `interface` is not, so declare its shape with `type`.
- `actions` (optional): named handlers awaited by `.page(name, args?)` (omitted `args` passes `null`).

`connectJar` returns `disconnect`; return it from your component's mount effect so remounts reconnect cleanly (connecting twice without disconnecting throws). Leave `field` uncontrolled during typing so the page does not restart IME composition.

## Test chain (`thumbjar/vitest`)

```ts
import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'

test('kyou converts to 今日', async (context) => {
  const run = await jar(context).thumb.keys('kyou').pick('今日').run()

  expect(run.text).toEqual('今日')
})
```

- Pass Vitest's `context`. Use `test.for` for parameterized tests (`test.each` does not pass `context`).
- Start each case with its own `jar(context)` and await `.run()`. Unrun or unawaited chains fail the test.
- Page side: `.page(name, args?)`, `.thumb`, `.steps(list)`, `.run()`.
- Finger side (after `.thumb`):
  - `.keys(letters)`: lowercase `a`–`z` only (romaji on `ja-JP`); keyboard controls Shift/capitalisation. Any other character, such as `.keys('Hello')`, fails the test as a malformed step: pass that text to `.type(text)`.
  - `.pick(candidate)` / `.space()`: directly after `.keys` to commit. On `ja-JP` iOS, `.space()` taps Return if composition stays open. Leaving `.keys` uncommitted is Android-only (skips on iOS).
  - `.type(text)`: exact text and case via keyboard maps. No letters on `ja-JP` (use `.keys`); on `ja-JP` iOS a space commits an open composition with Return first (see `docs/cases.md#platform-differences`).
  - `.enter()`, `.backspace(times = 1)`, `.page(name, args?)`.
  - `.tapCaret()`: a native tap on the field's caret, so the keyboard sees a user's tap there. Use it after a page step that loaded text: the iOS keyboard reads the field's text only on a native selection change, so after `.page('load', 'x')` the first letter of `.keys('the')` is `T`, and after `.page('load', 'x').thumb.tapCaret()` it is `t` (a following Space can still autocorrect the word). It types nothing, commits nothing and leaves an open `.keys` word open; `.pick`/`.space` cannot follow it. It refuses without touching; a mistake in the case (text selected, no caret, an `input`/`textarea`, the caret off screen or covered, an older `thumbjar/page`) fails the test like a malformed step and the call does not retry it (state `case-mistake`), while no reliable place to tap (no rectangle off an empty line, no single native node matching the field, no origin, the page changing between reads) ends as a driver fault. After the tap it fails when the selection moved, or with `the tap was not observed in the field` once the attempt or test stops its wait; it has no deadline of its own (`docs/cases.md#tapping-the-caret`).
  - `.doubleTap(at)` uses `.tap(at)` targeting, refusals and settle. Assert the step's `selectionAfter`, not menu readiness. Both English keyboards selected `brave` at 8 in `hello brave new world`; Japanese ranges differ (iOS `今日`, Android `は`), as do ranges around emoji. Records `doubleTap`.
  - `.tapPage(selector)` taps the middle of exactly one top-document match, inside or outside the field. Invalid, ambiguous, missing, framed, detached, empty, clipped, moving or covered targets refuse without touching. Either native read can report menu or keyboard coverage. On iOS place controls above the selection; Android's toolbar can appear after both reads. Records `tapPage` and requires trusted pointerdown on the target or a descendant, not click. Check page state for activation.
  - `.tap(at)` / `.longPress(at)`: a native tap, or a hold for the platform's long press, on the middle of grapheme `at` of the field's text (graphemes from 0, as `selectionAfter`). The page decides where the caret or selection lands; assert the step's `selectionAfter`. Android: `.tap(6)` on `hello world` gives 7, `.longPress(8)` selects 6–11. iOS: `.tap(6)` gives 6, and a long press places the caret (11), as on a real iPhone, with no selection. Text may be selected before either. Refuses without touching, as a case mistake (state `case-mistake`, not retried): no grapheme `at`, an `input`/`textarea`, the grapheme outside the visual viewport (scroll it into view with a page action first) or covered, an older `thumbjar/page`. No rectangle, a grapheme split across lines, no single native node or origin, or the page changing between reads is a driver fault. Waits, with no deadline of its own, for the touch to end in the field and then for three page frames in a row with no selection change, counted from after the finger lifted (an observed quiet period: a later selection change lands in the next step's read); records `tap`/`longPress` in `keys` (`docs/cases.md#tapping-and-long-pressing-the-text`).
- Without Vitest, `openJar()` from `thumbjar` returns the same chain (`openJar({name, signal})`); start the command with `thumbjar run`.
- `.steps(list)` accepts plain `Step` objects (`compose`, `type`, `enter`, `backspace`, `page`, `tapCaret`, `tap`, `doubleTap` or `longPress` with `at`, `tapPage` with `selector`).

Before touching the device, `.run()` checks every step. A step that is not a step fails the test with `Malformed step <n> (<type>): <why>`, on both platforms: a bad `type`, `letters` outside `a`–`z`, a `compose` step without a `commit`, a `page` step with an empty `name`, a `backspace` whose `times` is not a positive whole number, a `type` step whose `text` is not a string, a `tapPage` whose `selector` is not a string, a `tap`/`doubleTap`/`longPress` whose `at` is not a whole number from 0.

A well-formed step the platform's keyboard cannot drive skips the test with a note instead: `.pick` on a non-Japanese keyboard, `.type` with control characters or with letters on `ja-JP`, and on iOS uncommitted `.keys`, empty `ja-JP` `.keys` and a `.type` character the keyboard has no key for. A `.type` character Gboard has no key for skips the test after the rich-symbol search, the only point Android knows. Treat a skip as not run, never as a pass.

To start from existing content, type it on the keyboard, render it on load, or load it with a page action such as `.page('load', text)`.

## Assertions and `test.fails`

`.run()` returns `{text, selection, state, events, steps}` (`selection` in grapheme clusters; event selections in UTF-16 offsets). Both Chrome and Safari may leave a trailing non-breaking space (`\u00a0`) in a plain `contenteditable`; normalise `\u00a0` rather than loosening the assertion.

Page exceptions (unknown action or throwing handler) fail the test file and never retry, unless a `test.fails` test expected that exception with `expectPageException` (see `docs/vitest.md#expecting-a-page-exception`). Assertions never retry on either platform (see `docs/cases.md#retries` for Android driver retries).

For known-bug tests using `test.fails`, thumbjar's setup file fails the whole file if the test left an open `jar(context)` chain, made no driver call, or ended on infrastructure (`inconclusive`, `device offline`, `driver fault` or incomplete).

## Collection and file budgets

`thumbjar run` prepares the device and serves the page before it starts your command, so a test file's top-level code already has both. Each test gets up to 661 s (Android) or 1500 s (iOS), and the command as a whole has ~154 min (Android) or ~83 min (iOS) inside the 195-minute whole-run deadline.
