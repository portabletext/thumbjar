# Writing cases

A case is a `jar(context)` chain. It opens your page, runs keyboard and page steps in order, and returns what the page recorded. The same test API runs on Android and iOS; where keyboard behaviour differs, both platforms are shown side by side below.

```ts
import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'

test('compose and clear', async (context) => {
  const run = await jar(context)
    .thumb.keys('kyou')
    .pick('今日')
    .enter()
    .page('clear')
    .run()

  expect(run.steps.map((step) => step.status)).toEqual(['done', 'done', 'done'])
  expect(run.text).toEqual('')
})
```

## jar(context)

`jar(context)` takes Vitest's `TestContext` and starts a chain for the device project the test file belongs to. That project declares the platform, keyboard and layout the test file expects; `thumbjar run` supplies the prepared device and the page. The run counts against that test's timeout, fails the test for a malformed step and skips it when the keyboard cannot drive a step, and names its artifacts after that test. For parameterized tests, use `test.for` (it passes `context`; `test.each` does not).

The chain has a page side and a finger side.

- `.page(name, args?)` calls a page action.
- `.thumb` switches to the finger side, which taps the keyboard.
- `.steps(list)` appends steps as plain data; see [Steps as data](#steps-as-data).
- `.run()` drives the steps once and returns `Promise<Run>`.

On the finger side:

- `.keys(letters)` taps one key per character using lowercase `a` to `z` (romaji on Japanese, such as `kyou`). The keyboard decides Shift state and capitalisation. Any other character is a malformed step: pass that text to `.type(text)`.
- `.pick(candidate)` directly after `.keys` taps that conversion candidate on Japanese (`ja-JP`). The step fails if the candidate is missing. On Android Gboard the call can end `conversion-row-gone` for an open reading, or `composition-split` for a second recorded `compositionstart` after a page step without a recorded `compositionend` for the open reading. Both can be page failures and neither is retried (see [Expecting a failure](vitest.md#expecting-a-failure)). The iOS driver skips chains that leave the reading open across a page step. A missing candidate on a supported iOS chain remains a fault.
- `.space()` directly after `.keys` taps Space, committing the word. It is one step, however many keys that takes: on Japanese iOS, Space converts without committing, so `.space()` then taps Return if the page still reports an open composition, and both taps and every event they cause belong to that one step. In `run.steps` the `.keys` and its commit are one record, so a step index means the same on every keyboard.
- `.type(text)` taps the exact characters in `text`, case included. On iOS, if the page receives the last key but drops the input, the step is still `done`. Check `events` and `stateAfter` for the page's response. If characters remain, the step fails and names the text not typed. On Android, Gboard's keydowns never name the key, so a tap that types nothing fails the step and keeps the map, whether or not it is the last tap. On Japanese, `.type` cannot take letters (pass romaji to `.keys`); on Japanese iOS a space commits an open composition with Return first (see [Platform differences](#platform-differences)).
- `.enter()` taps the keyboard's action key on Android or Return on iOS, waits 1.5 seconds, and records the page.
- `.backspace(times = 1)` taps Delete `times` times, waits 1.5 seconds, and records the page.
- `.tapCaret()` taps the screen where the field's caret is, so the keyboard sees a user's tap at the caret. See [Tapping the caret](#tapping-the-caret).
- `.doubleTap(at)` double taps grapheme `at`. The platform chooses the selection.
- `.tapPage(selector)` taps the middle of one page element, inside or outside the field. See [Selecting and tapping page controls](#selecting-and-tapping-page-controls).
- `.tap(at)` taps the middle of grapheme `at` of the field's text, and `.longPress(at)` holds a finger there for the platform's long press. The page decides where the caret or the selection lands. See [Tapping and long-pressing the text](#tapping-and-long-pressing-the-text).
- `.page(name, args?)` runs a page action and switches back to the page side.

Every method returns the same chain, so start each case with its own `jar(context)`. Each chain runs once; leaving a chain unrun or failing to await `.run()` fails the test.

A helper that takes or returns part of a chain names its type: `jar(context)` returns a `Jar`, `.thumb` a `Thumb`, and `.keys(letters)` a `Keys`, all exported from `thumbjar`.

Runs drive the device one at a time in the order started. Time waiting behind earlier runs counts against the calling test's timeout.

## Without Vitest

`openJar()` from `thumbjar` returns the same chain as `jar(context)`, for `node --test` or a script of your own. Start the command with `thumbjar run`, which prepares the device the chain types on.

Save the interaction in `interaction.mjs` so you can [reuse it in Vitest](vitest.md#reusing-a-script).

```js
export const steps = [
  {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
]
```

In `explore.mjs`:

```js
import {openJar} from 'thumbjar'
import {steps} from './interaction.mjs'

const run = await openJar({name: 'kyou'}).steps(steps).run()
console.log(run.text)
```

With the device set up and your [connected page](page.md) running on port 5173:

```sh
npx thumbjar run --device android --keyboard ja-JP --url http://localhost:5173 -- node explore.mjs
```

To compare the events from picking 今日 with the model even if a later action throws, enable `timeline: true` on the page and [read the recording](running.md#reading-a-timeline). The file is separate from `Run` and the verdict.

`name` names the call's folder under `out/`, `jar` by default. `signal` aborts the device work in flight, for a runner that times a test out. A step the keyboard cannot drive rejects `.run()` with `UnsupportedStepsError`, and its `note` names each step and why. The check runs before any device work, except for an Android `.type` character with no key, which is found only during the run, so earlier steps may already have run. Workers of one command take turns on the device.

## Platform differences

| Step or behaviour                            | Android (Gboard in Chrome)                                                                                                                                                                             | iOS (iOS keyboard in Mobile Safari)                                                                                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keyboards                                    | Any regional BCP-47 tag Gboard offers (`layout` optional).                                                                                                                                             | `en-US` and `ja-JP`.                                                                                                                                                                                                                              |
| `.keys(letters)` outside lowercase a-z       | Fails the test as a malformed step.                                                                                                                                                                    | Fails the test as a malformed step.                                                                                                                                                                                                               |
| `.keys(letters)` without `.pick` or `.space` | Supported; leaves the word open for the next step.                                                                                                                                                     | Skips the test before opening Safari.                                                                                                                                                                                                             |
| `.keys('')` on `ja-JP`                       | Supported.                                                                                                                                                                                             | Skips the test (Japanese words need letters).                                                                                                                                                                                                     |
| `.pick(candidate)` on non-Japanese           | Skips the test.                                                                                                                                                                                        | Skips the test.                                                                                                                                                                                                                                   |
| `.type(text)` characters                     | Any character on mapped text layouts, plus on-demand search of Gboard's rich-symbol tabs. Some full-width punctuation on `ja-JP` (such as `！`, `「`) has no key, and skips the test after the search. | Any character on the simulator keyboard's mapped pages, checked before opening Safari. On `ja-JP`, space commits any open composition with Return first and types `' '` (`空白`) or `'\u3000'` (`全角空白`), switching back to letters if needed. |
| Keyboard settings                            | Uses Gboard defaults on the Play Store image.                                                                                                                                                          | Enables autocorrect and predictive text on every session (fails if WebDriverAgent does not apply them).                                                                                                                                           |
| `.tapCaret()`                                | Taps the caret through uiautomator2. Gboard reads the field's text again on any selection change, a script's included, so the tap changes nothing it types after loaded text.                          | Taps the caret through WebDriverAgent. The keyboard reads the field's text only on a native selection change, so after loaded text it is what makes the next word follow that text (see [Tapping the caret](#tapping-the-caret)).                 |
| `.tap(at)`                                   | Taps through uiautomator2. Chrome puts the caret at the boundary nearest the touch: `.tap(6)` on the `w` of `hello world` leaves it at 7.                                                              | Taps through WebDriverAgent. Safari puts the caret at an edge of the word under the touch: `.tap(6)` on the `w` of `hello world` leaves it at 6.                                                                                                  |
| `.doubleTap(at)`                             | Selects an English word. At 2 in `今日はいい天気です`, selected `は`.                                                                                                                                  | Selects an English word. At 2 in the same text, selected `今日`.                                                                                                                                                                                  |
| `.tapPage(selector)`                         | Checks the floating toolbar and active keyboard in screen pixels. The toolbar can appear late.                                                                                                         | Checks the menu and keyboard in screen points. The menu can cover controls below the selection.                                                                                                                                                   |
| `.longPress(at)`                             | Selects the word: `.longPress(8)` on the `r` of `hello world` selects 6–11, and Chrome shows its text menu.                                                                                            | Places the caret, as on a real iPhone, and selects nothing: `.longPress(8)` on the `r` of `hello world` leaves the caret at 11 (see [Tapping and long-pressing the text](#tapping-and-long-pressing-the-text)).                                   |
| Driver retries                               | Retries eligible faults and digit mistaps once (see [Retries](#retries)).                                                                                                                              | None; one attempt per `.run()`.                                                                                                                                                                                                                   |

See [ios.md](ios.md) for iOS-specific notes on simulator tips, focus fallback and first-session WebDriverAgent builds.

## Keyboard maps

`.type(text)` follows a map of the keyboard's pages (letters, capitals, numbers and symbols) to type exact characters without guessing coordinates. Both platforms write the active map to `out/thumbjar-keys.json`.

- **Android:** `thumbjar run` walks Gboard's text layouts during preparation on the first run for an emulator and Gboard version, and caches the map in the AVD directory (`ANDROID_AVD_HOME`). When `.type(text)` needs an unmapped symbol, the driver searches Gboard's rich-symbol tabs for up to 90 seconds within the attempt and saves what it finds. If time runs out, the error names the missing character and pages searched; run again to continue. When the search ends and no page types the character, the test skips with a note naming it and the pages searched.
- **iOS:** `thumbjar run` walks the simulator's keyboard during preparation, in Mobile Safari on a scratch page, and caches the map in `~/.thumbjar` (one file per simulator runtime, device type identifier, keyboard and layout). If the device type is missing, unreadable or not a simulator device type identifier, the run logs why it skips the cache and walks the keyboard for that run only. Space is not stored because its label changes with keyboard state and is read live. If `.type(text)` asks for a character not in the map, the test skips before Safari opens, with a note naming the character.

If a key types something unexpected or the keyboard shows an unmapped page, the step fails with `Key map out of date` (or `Gboard key map out of date, run thumbjar again.`) and deletes the cached map so the next run rebuilds it.

On iOS, missing input never invalidates the map when the page recorded a `keydown` for the requested character. The key must match exactly, including case. A non-breaking space counts as a space, but an ideographic space is distinct. If this was the last tap, the step ends `done` with the page's state, even if the field and keyboard disappeared. On Android, Gboard's keydowns do not name the key (`Unidentified`, `keyCode: 229`), so a tap that types nothing still fails the step there, and the map is kept.

## Steps as data

`.steps(list)` takes `Step` objects for tests generated from data. Each variant matches a chain method.

- `{type: 'compose', letters, commit}` matches `.keys(letters)`, with `commit` set to `{candidate: '今日'}`, `'space'` or `'none'`.
- `{type: 'type', text}` matches `.type(text)`.
- `{type: 'enter'}` matches `.enter()`.
- `{type: 'backspace', times?}` matches `.backspace(times)`.
- `{type: 'page', name, args?}` matches `.page(name, args)`.
- `{type: 'doubleTap', at}` matches `.doubleTap(at)`.
- `{type: 'tapPage', selector}` matches `.tapPage(selector)`.
- `{type: 'tapCaret'}` matches `.tapCaret()`.
- `{type: 'tap', at}` matches `.tap(at)`, and `{type: 'longPress', at}` matches `.longPress(at)`.

```ts
import type {Step} from 'thumbjar'
import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'

const steps: Step[] = [
  {type: 'page', name: 'load', args: 'x'},
  {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
]

test('from data', async (context) => {
  const run = await jar(context).steps(steps).thumb.enter().run()
  expect(run.text).toEqual('x今日\n')
})
```

## Malformed steps

Before touching the device, `.run()` checks that every step is a step. A step that is not fails the test, on Android and iOS alike, with an error naming every malformed step by its position and type.

```
Malformed step 2 (backspace): `times` is 0, not a positive integer
```

A step is malformed when it is not an object, when its `type` is not one of the ten, or when a field it needs is missing or has the wrong value: `letters` outside lowercase `a` to `z`, a `compose` step without a `commit`, a `page` step with an empty `name`, a `backspace` whose `times` is not a positive whole number, a `type` step whose `text` is not a string, a `tapPage` whose `selector` is not a string, or a `tap`, `doubleTap` or `longPress` whose `at` is not a whole number from 0.

`.keys(letters)` names keys by their lowercase letter, so `.keys('Hello')` is malformed. To type text with its case, use `.type(text)`.

## Unsupported steps

`.run()` then checks whether the platform's keyboard can drive each step. `.pick` on a non-Japanese keyboard, `.type` with control characters, and `.type` with letters on Japanese cannot be driven on either platform; iOS also cannot drive uncommitted `.keys` (`commit: 'none'`), empty `ja-JP` `.keys`, or a `.type` character its mapped keyboard has no key for. When a step cannot be driven, `.run()` skips the whole test with a note naming each such step and why.

On Android, a `.type` character with no key is known only once the rich-symbol search ends, so that test skips after the device work, with the same note plus the pages searched.

A step that fails while running ends the attempt; see [Failed steps](#failed-steps).

## Page steps

A page step awaits the handler registered under `name` in `connectJar({actions})`. `args` must be JSON; omitting `args` passes `null`. The driver evaluates the action in Chrome (Android) or Safari (iOS) and waits up to 10 seconds for its promise. Resolve the handler once your editor has rendered: the driver reads the page and the keyboard sees the DOM as soon as it settles.

An unknown action fails with `Unknown page action: <name>`, and a throwing handler fails with its error. Both are page exceptions: they are never retried, and the setup file fails the test file unless a `test.fails` test expected the exception with [`expectFailure`](vitest.md#expecting-a-failure) or `expectPageException`. On Android, cases containing `.page()` or `.tapPage()` skip the final unexpected-digit mistap check because an action or a page control can insert any text.

## Starting from existing content

Type starting text on the keyboard, render it when the page loads, or load it with a page action (see [page.md](page.md#starting-text)).

```ts
connectJar({
  field,
  getText: () => field.textContent,
  actions: {
    load: async (text) => {
      field.textContent = String(text)
      // Put the caret after the text, where the keyboard types next.
      getSelection()?.selectAllChildren(field)
      getSelection()?.collapseToEnd()
      await rendered()
    },
  },
})
```

```ts
const run = await jar(context)
  .page('load', 'Hi')
  .thumb.keys('kyou')
  .space()
  .run()
```

The driver focuses the field before the first step, so the action runs on a focused field and the selection it sets is where the keyboard types next. Loaded text starts cold for the keyboard: it has no word in progress or learned context. On iOS, the keyboard also starts with Shift on after loaded text, so `.keys('the')` starts with a capital `T`. To have it read the loaded text as a user's keyboard would once they tapped into it, tap the caret first: after `.page('load', 'x').thumb.tapCaret()`, `.keys('the')` starts with a lowercase `t` (see [Tapping the caret](#tapping-the-caret)). Use `.type('the')` when exact case matters and the keyboard's own reading does not. On Android, the unexpected-digit check allows any digit already in the field before the first step.

## Tapping the caret

`.tapCaret()` taps the screen where the field's caret is, as a user does who taps where they are about to type. The keyboard sees that native tap, where it never sees a page script move the selection. Use it after a page step that changed the text or the selection, so the keyboard reads the field as it is: on iOS, the keyboard reads the text around the caret only on a native selection change, so without the tap it decides capitalisation and suggestions from what the field held before the script ran.

```ts
const run = await jar(context)
  .page('load', 'x')
  .thumb.tapCaret()
  .keys('the')
  .space()
  .run()

// The keys step is the third. Without `.tapCaret()`, the iOS keyboard's first letter is `T`.
const typed = run.steps[2]?.events.find((event) => event.type === 'beforeinput')
expect(typed?.data).toEqual('t')
```

The step does not type. It leaves the text and the selection where they were, and an uncommitted `.keys` word before it stays open, as it does for a user's tap on the caret. Like `.enter()`, it ends the place where `.pick` or `.space` may commit, so commit a word before it.

When neither the collapsed range nor the same point in adjacent text has a rectangle, the tap can still go at the start of an empty line's content box: the left edge for left-to-right text, the right edge for right-to-left text. The alignment must put the text there (`start`, `justify` or the matching edge). Besides a bare empty line with no children or only breaks, this covers one wrapped `<br>`:

- The line is the field or a block inside it, with `display: block`, `writing-mode: horizontal-tb`, zero text indent and no generated content.
- The line contains only one chain of inline wrappers ending in one `<br>`. Empty text nodes are ignored. No other siblings or text are allowed.
- The wrappers and the `<br>` have `display: inline`, zero padding, borders and margins on every side, static positioning, no transform, baseline vertical alignment and no generated `::before` or `::after` content. They share the line's direction and writing mode and have `unicode-bidi: normal`.

This placement assumes the wrappers lay out like the line. It does not measure their font metrics or line height.

It refuses before touching the screen, with a reason naming why. A refusal that is a mistake in the case fails the test the way a [malformed step](#malformed-steps) does, on Android and iOS alike: the call's outcome is `failed`, its state `case-mistake`, and the call does not retry it. The call's rejection fails the call; `thumbjar run` also derives the test as `failed` with the call's reason, and the Vitest adapter fails the file, in `test.fails` too, when the test catches the rejection, and when it skips afterwards. Vitest's own state of the test is unchanged. This holds for the attempt that made the call. Only `thumbjar run`'s retry on a fresh device, after it found the device lost, runs the case again (see [running.md](running.md)). That happens when:

- text is selected, since there is no caret to tap;
- the field has no caret in it;
- the field is an `input` or a `textarea`, whose caret the page cannot measure;
- the caret is outside the visual viewport, such as under the keyboard or scrolled out of view;
- something else on the page covers the caret;
- the page bundles a `thumbjar/page` older than the driver, which does not count touches.

A refusal because the driver has no reliable place to tap is the driver's own limit. It ends the call as any other driver fault does (see [Retries](#retries)): as a `driver fault` when the attempt has sent no input, and `inconclusive` after an earlier step typed. That happens when:

- the caret has no rectangle, even measured inside the text beside it, and is not on a supported empty line;
- the native hierarchy has no web view, no node with the field's width, or more than one, so the driver cannot tell which node is the field;
- no edge of the field gives an origin to place the target from;
- the page changed between the driver's two reads of the caret, before and after it read the native hierarchy.

After the tap, the step waits for a trusted touch end in the field. It has no deadline of its own: on Android the attempt's 180-second deadline stops the wait and the call ends `inconclusive`, and on iOS, which has no attempt deadline, the test's timeout stops it as it stops any step. The step's record then says `the tap was not observed in the field`. The step also fails when the selection's grapheme offsets in the field's text change, which ends the call `inconclusive`. The tap is input, so the call retries neither failure.

The selection check compares text offsets, not DOM points. The end of one block, an empty block and the start of the next block can all have the same offset. To check which block received the input, type after the tap and assert each block's text with `stateAfter`.

## Tapping and long-pressing the text

`.tap(at)` taps the screen on the middle of grapheme `at` of the field's text, and `.longPress(at)` holds a finger there for the platform's long press. `at` counts grapheme clusters from 0, as `selectionAfter` does, so `at` 3 of `café` is the `é` however it is encoded. The step does not say where the caret or the selection should land: the page and the platform decide, and the step's `selectionAfter` records what they did.

```ts
const run = await jar(context)
  .page('load', 'hello world')
  .thumb.tap(6)
  .type('new ')
  .run()

// Android puts the caret after the `w` (7), iOS before it (6).
expect(run.steps[1]?.selectionAfter).toEqual({anchor: 7, focus: 7})
```

On iOS, a long press in editable text places the caret, as on a real iPhone. Android selects the word. Apple's [iPhone User Guide](https://support.apple.com/guide/iphone/select-and-edit-text-iph1a9cae52c/18.0/ios/18.0) describes it: "Touch and hold to magnify the text, then move the insertion point by dragging it." A double tap selects a word on iOS: use [`.doubleTap(at)`](#selecting-and-tapping-page-controls).

Text may be selected before either step. Like `.tapCaret()`, each ends the place where `.pick` or `.space` may commit.

The step refuses before touching the screen, with a reason naming why. These refusals are mistakes in the case and fail the test the way a [malformed step](#malformed-steps) does, without a retry (state `case-mistake`). The test fails and so does its file, in `test.fails` too and when the test catches the rejection or skips afterwards, in the attempt that made the call:

- the field's text has no grapheme `at`, as `.tap(11)` on `hello world`;
- the field is an `input` or a `textarea`, whose text the page cannot measure;
- the grapheme's middle is outside the visual viewport, such as under the keyboard or scrolled out of view: scroll it into view in a page action first;
- something else on the page covers the grapheme's middle;
- the page bundles a `thumbjar/page` older than the driver, which does not count touches.

These are the driver's own limits and end the call as a driver fault, as `.tapCaret()`'s do: the grapheme has no rectangle, or is drawn in two pieces as across a line break; the native hierarchy has no web view, or not exactly one node with the field's width; no edge of the field gives an origin; or the page changed between the driver's two reads of the grapheme.

After the touch, the step waits until the page sees it end in the field: a tap ends with a trusted `pointerup`, an iOS long press too, and an Android long press with the `pointercancel` Chrome raises once it selected the word, about halfway through the hold. Once the native touch has returned, so the finger has lifted, the step then waits until the page has rendered three frames in a row with no `selectionchange`, counted from after the finger lifted. That is a quiet period the page observed, not a signal from the browser that the touch is done: a selection change that comes later than it is recorded by the next step's read, not by this step's `selectionAfter`. Neither wait has a deadline of its own: the attempt's deadline on Android or the test's timeout on iOS stops it, and the step's record says the touch was not observed, or the selection did not settle. The touch is input, so the call does not retry it. The step records `tap` or `longPress` in its `keys`.

## Selecting and tapping page controls

For a page with an Annotate button above the field:

```ts
const run = await jar(context)
  .page('load', 'hello brave new world')
  .thumb.doubleTap(8)
  .tapPage('#annotate')
  .run()

expect(run.steps[1]?.selectionAfter).toEqual({anchor: 6, focus: 11})
```

Read the double tap's record, not the final selection: tapping the button may blur the field. On both English keyboards the double tap selected `brave`. The platform chooses the range. Japanese ranges differ (iOS `今日`, Android `は`), as do ranges around an emoji.

`.doubleTap(at)` uses [the same grapheme, refusals and quiet frames as `.tap(at)`](#tapping-and-long-pressing-the-text). After the native gesture returns, the step requires a new trusted touch end in the field, not a fixed number of ends. Another end during the quiet frames restarts the count. The step does not wait for a native menu or promise one will appear.

Once the selection settled, a double tap that left no text selected in the field fails its step: `the double tap at 8 selected no text: the caret is at 11 after it`. The touch was input, so the call ends `inconclusive` and is not repeated. The iOS simulator sometimes takes a double tap as two single taps that only place the caret, although the page records a `dblclick`: in probes, about 4 double taps in 100 on iOS and none on Android. A page that clears the selection right after the double tap gets the same failure, so assert a collapse through another step, not through `.doubleTap(at)`. A test that needs the selection on iOS can accept this failure as the outcome of that run.

`.tapPage(selector)` counts **all** matches of the CSS selector in the top-level document, including hidden and off-screen matches. The element may be inside or outside the field. These are case mistakes: the step refuses without touching and the call does not retry.

- The selector is invalid, matches nothing or matches more than one element. An iframe is not supported, and the top-level document is the only one searched, so a target inside one matches nothing.
- The element is detached, has zero size, is not fully inside the visual viewport, or the middle hits neither the element nor a descendant.
- The target or its geometry changes between the page reads.
- A native menu or keyboard covers the mapped point. The refusal includes the container's rectangle and the point. On iOS the menu can cover a button below the selection.

The two page reads surround two consecutive native hierarchy reads. Either native read can refuse the tap. These are snapshots: Android's floating toolbar can appear about 200 ms after a double tap, even after both reads. As for `.tap(at)`, failure to map the page to the screen is a driver fault, and so is a mapped screen point that differs between the two native reads.

After sending once, the driver waits for a trusted `pointerdown` on the element or a descendant, then waits for three quiet frames after the tap returned, as `.tap(at)` does, and reads the normal step boundary. Missing arrival fails the step; the tap is never resent. A pointerdown does not prove activation: Safari can deliver it without a click inside the field. To check activation, assert the page's own state.

## Run

`.run()` returns a `Run`.

- `text`: the page's text after the last step (`string | null`).
- `selection`: `{anchor, focus}` in grapheme clusters after the last step, or `null` when outside the field.
- `state`: the `getState` value after the last step, when provided.
- `events`: every recorded event from the first step on.
- `steps`: one `StepRecord` per step.

## Step records

Each entry in `run.steps` has:

- `type`: the step's type.
- `status`: `'done'`, `'failed'` or `'skipped'`.
- `reason`: why a step is not `'done'`.
- `textAfter`, `selectionAfter`, `focusedAfter`: the field state after the step.
- `stateAfter`: the `getState` value after the step, when provided.
- `events`: events recorded during the step.
- `keys`: keys tapped by the driver, in order. A page touch records its label before dispatch: `caret` for `.tapCaret()`, `tap` for `.tap(at)`, `doubleTap` for `.doubleTap(at)`, `tapPage` for `.tapPage(selector)` and `longPress` for `.longPress(at)`.

## Boundaries

The driver reads the page at boundaries (text, state, selection, focus and event count in one read). The first boundary is after focusing the field; each subsequent boundary is after a step. A step's `events` are those between the boundary before it and the boundary after it, so events from loading or focusing the page are in no step.

The driver does not wait for `keyup`. A release after a step's boundary normally lands in the next step, even if the `keydown` was in the previous one. A release after the final boundary may be missing. On iOS, a late duplicate `compositionend` goes back to the step that composed the word, along with any releases between the last boundary and that duplicate. A `keydown` between the two ends makes that attribution ambiguous and fails the run.

`Run` and step-record selections count grapheme clusters. Event selections from `connectJar` count UTF-16 offsets. Both Chrome and Safari can leave a trailing non-breaking space (`\u00a0`) in a plain `contenteditable`; normalise it in assertions when testing a plain element.

## Failed steps

A step that throws ends the attempt and marks later steps `'skipped'`. The driver reads the page once more for the failed step's `textAfter`, `selectionAfter` and `focusedAfter` (`null` if unreadable).

When a step throws on the final attempt, `.run()` rejects with an error listing every step's position, type, status, reason and `textAfter`, with the thrown error as its `cause`.

## Retries

Assertions never retry on either platform.

- **Android:** each attempt has a 180-second deadline. A device fault before any keyboard input is retried once after stopping Chrome and confirming it restarted with a new process. An unexpected digit during `.keys` (from a long press on a number hint) is also retried once; a second mistap ends the run as `inconclusive`. Faults after input are not retried because input may still arrive. An `adb` lost-device error ends the run as `device offline`. Missing letters, missing candidates and a [caret tap](#tapping-the-caret) refused for a mistake in the case are never retried. Retry artifacts carry a `-retry` suffix (see [running.md](running.md#artifacts)).
- **iOS:** no driver or transport retries. A call makes one attempt; a fault before a typing tap ends as `driver fault`, and one after a typing tap ends as `inconclusive`.

For whole-run infrastructure retries on a freshly booted device, see [running.md](running.md#the-retry).
