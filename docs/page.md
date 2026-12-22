# Setting up the page

thumbjar types into a page you build and serve. Connect the page's field with `connectJar` from `thumbjar/page`, bundled alongside your editor. The driver then reads the page's text, selection and events (from Chrome over the Chrome DevTools Protocol on Android, and from Safari over WebDriver on iOS) and calls the page's actions.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/page-dark.svg">
  <img src="../assets/page.svg" alt="Your page, in Chrome on Android or Safari on iOS, calls connectJar from thumbjar/page with its field. connectJar records keydown, keyup, beforeinput, input and composition events on the field and answers the driver on your machine, which reads the page and calls its actions over the Chrome DevTools Protocol or, on iOS, WebDriver.">
</picture>

## connectJar

```ts
import {connectJar} from 'thumbjar/page'

const field = document.querySelector<HTMLElement>('[contenteditable]')!

connectJar({
  field,
  getText: () => field.textContent,
  getState: () => ({length: field.textContent?.length ?? 0}),
  actions: {
    load: (text) => {
      field.textContent = String(text)
      // Put the caret after the text, where the keyboard types next.
      getSelection()?.selectAllChildren(field)
      getSelection()?.collapseToEnd()
    },
    clear: () => {
      field.textContent = ''
    },
  },
})
```

`connectJar` takes these options.

- `field`: the element the keyboard types into (`textarea`, text `input` or `contenteditable`). Events are recorded on it. On Android, give the field at least one CSS pixel of width and height. The driver taps its center without resizing it, and a smaller field fails a test call without a retry (`case-mistake`). Preparation also taps the field, in the English warm-up and the Japanese dictionary check, so the page needs a tappable field there too.
- `getText`: returns the text your test asserts on, as a string or `null`. Read it from your editor's model when it has one.
- `getState` (optional): returns extra state as JSON, such as your editor's document. It is typed `Json`, so a value JSON cannot hold, such as a DOM `Selection`, is a compile error. Readonly arrays and objects are fine. A value typed by an `interface` is not, because TypeScript does not treat an interface as having an index signature; declare its shape with `type` instead.
- `actions` (optional): maps names to handlers that page steps await. A step without `args` passes `null`. See [cases.md](cases.md#page-steps).
- `timeline` (optional, off by default): set it to `true` to [compare the field with your model](#recording-a-timeline) during a run.

`thumbjar/page` also exports the types `ConnectJarOptions`, for code that builds the options, and `Json`, for the value `getState` returns and the `args` an action takes.

Exceptions thrown from `getText`, `getState` and actions fail the step that read or called them.

In event records, a field's text is its `value` for an `input` or `textarea` and its `textContent` otherwise.

## Recording a timeline

If the field shows a conversion but your editor drops it, set `timeline: true` in your existing `connectJar` call. Have `getText()` read your editor's model, not the DOM:

```js
connectJar({
  field,
  getText: () => editor.getText(),
  getState: () => ({hintVisible, patchCount}),
  timeline: true,
})
```

Rebuild the page with the same version of `thumbjar/page` as your driver. A page built before this option was available produces no timeline file. Use cheap, side-effect-free getters. Recording reads them synchronously before the first step (even with zero steps) and after successful steps. These extra reads can affect timing. If a value is too large or throws during sampling, the row omits it and lists its name in `errors`. A getter that throws when the driver reads the result of a step still fails the call.

Compare `live` (`value` for controls, `textContent` otherwise) with `model` (`getText()`) and `state` (`getState()`, if supplied). `markup` is the field's `innerHTML`, not its live value or the visibility of a sibling hint. Supply those editor details yourself. `focused` is true when the field or a descendant has focus. `selection.anchor` and `selection.focus` preserve direction in UTF-16 offsets, not the grapheme offsets of step records.

Each `boundary` row is a separate read after the driver records the step, so `model` can differ from `textAfter` in `Run.steps`. Each `event` row records dispatch order, `isTrusted` and a provisional copy of the event. Later changes such as `defaultPrevented` aren't reflected. A false trust flag doesn't identify the source or explain a lost edit. On iOS, `Run.steps` can group a late `compositionend` with an earlier step. Use the timeline for dispatch order. A matching field and model at a boundary doesn't establish that an edit was saved elsewhere.

[Inspect the local file](running.md#reading-a-timeline) before starting another run. It can contain sensitive text, markup and editor state.

## Connecting from a component

`connectJar` returns `disconnect`, which removes its listeners and disconnects the page. Call it when the field unmounts. A page that keeps its field until unload can ignore it. In React, return it from the effect that mounts the editor:

```ts
import {connectJar} from 'thumbjar/page'

useEffect(
  () =>
    connectJar({
      field: editorElement,
      getText: () => editorElement.textContent ?? '',
      getState: () => ({caret: getSelection()?.focusOffset ?? null}),
      actions: {load: (text) => setContent(text)},
    }),
  [],
)
```

A page connects one field at a time. Calling `connectJar` again before `disconnect` throws `this page is already connected to the jar`.

The driver waits for the page to connect after it loads, so the field may mount after the first render. A page that re-mounts its field during a run calls `disconnect` and connects the new field. The driver waits up to 20 seconds for it to reconnect, and events from both fields stay in order in the step's and run's event lists.

## Starting text

The page owns its starting text.

1. **Type it** with the keyboard when a user would type it.
2. **Create the editor with it** on load for content that was already there, such as an open document.
3. **Load it with a page action** when tests need different starting states. Register an action such as `load` and call `.page('load', state)`. See [cases.md](cases.md#starting-from-existing-content).

Once the field is ready, leave it to the keyboard. Writing the field's value back from your own state on every input, as a controlled React `value` prop does, interrupts IME composition (on Android, Gboard restarts and nests the composition).

## What gets recorded

`connectJar` listens on `field` for `keydown`, `keyup`, `beforeinput`, `input`, `compositionstart`, `compositionupdate` and `compositionend`. Each event record holds these properties.

- `type`, `inputType` and `data`. Key events have no `inputType` or `data`.
- `text`: the field's text when `connectJar`'s listener saw the event. A listener that ran before it may already have changed the field.
- `selection`: `{anchor, focus}` in UTF-16 offsets, keeping selection direction, or `null` when outside the field, read at the same moment as `text`.

`keydown` and `keyup` records also include:

- `key`, `keyCode` and `shiftKey`. An IME key often reads `key: 'Unidentified'` and `keyCode: 229`.
- `code` and `repeat`, exactly as the browser reports them. An empty `code` is valid. `repeat: false` does not rule out a repeat by the operating system.
- `isComposing` and `cancelable`.

`beforeinput` and `input` records also include:

- `isComposing` and `cancelable`.
- `targetRanges`, when the browser supports it. Each range is `{start, end}` in UTF-16 offsets, or `null` for a range outside the field (`[]` when empty).

`keydown`, `beforeinput` and `input` records get `defaultPrevented`, read on a zero-delay timer after dispatch completes, so it covers listeners that run after `connectJar`'s. On those records, absent means unread, not `false`. `connectJar` deliberately does not sample cancellation on `keyup`, so a `keyup` record never has `defaultPrevented`.

`connectJar` records the events its listener on the field sees. A `keydown` that a listener on an ancestor stops during capture, or that a listener on the field stops with `stopImmediatePropagation()` before `connectJar`'s listener runs, is not recorded.

A property that throws when read is recorded as `null`.

thumbjar does not infer missing events, pair downs with ups or wait for a release. You may see just one of the two, or see them in [different steps](cases.md#boundaries). After upgrading, rebuild the page bundle with the updated `thumbjar/page` to record releases and the new key fields.

`connectJar` also counts trusted touches that end in `field`, one per touch by its `pointerup`, which [`.tapCaret()`](cases.md#tapping-the-caret) waits for to know its tap arrived. It counts the touches the browser cancels in `field` apart, by their `pointercancel`, as Chrome raises for a long press once it selected the word, and watches for a quiet selection: once the driver asks, after its native touch returned, it waits for three frames in a row, rendered after that request, with no trusted `selectionchange` and no touch ending. [`.tap(at)` and `.longPress(at)`](cases.md#tapping-and-long-pressing-the-text) wait for these. The quiet frames are a period the page observed, not a sign from the browser that the touch is done. The counts are not events: they are in no event list, and a page does not read them.

For [`.tapPage(selector)`](cases.md#selecting-and-tapping-page-controls), the bridge tracks the matched element across reads and records a trusted `pointerdown` on it or a descendant in document capture. This private arrival flag is not a public event and does not indicate a click.
