# Setting up the page

thumbjar types into a page you build and serve. That page connects its field to thumbjar, the jar, with `connectJar` from `thumbjar/page`. Bundle `thumbjar/page` into the page as you bundle your editor. The jar then reads the page's text, selection and events, from Chrome over the Chrome DevTools Protocol on Android and from Safari over WebDriver on iOS, and calls the page's actions.

![Your page, in Chrome on Android or Safari on iOS, calls connectJar from thumbjar/page with its field. connectJar records beforeinput, input and composition events on the field and answers the driver on your machine, which reads the page and calls its actions over the Chrome DevTools Protocol or, on iOS, WebDriver.](../assets/page.svg)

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

- `field` is the element the keyboard types into: a `textarea`, a text `input` or a `contenteditable` element. Events are recorded on it.
- `getText` returns the text your test asserts on, as a string or `null`. Read it from your editor's model when it has one.
- `getState` is optional and returns more state, such as your editor's document. Keep it JSON-serializable so it can reach the jar.
- `actions` is optional and maps names to handlers that page steps await. A step without `args` passes `null`. See [cases.md](cases.md#page-steps).

Exceptions thrown from `getText`, `getState` and actions fail the step that read or called them.

In event records, a field's text is its `value` for an `input` or a `textarea` and its `textContent` otherwise.

## Connecting from a component

`connectJar` returns `disconnect`, which removes the listeners it added and disconnects the page from the jar. Call it when the field goes away. A page that keeps its field until it unloads can ignore it. In React, return it from the effect that has the mounted editor, here an element from a ref:

```ts
import {connectJar} from 'thumbjar/page'

useEffect(
  () =>
    connectJar({
      field: editorElement,
      getText: () => editorElement.textContent ?? '',
      getState: () => ({selection: getSelection()}),
      actions: {load: (text) => setContent(text)},
    }),
  [],
)
```

A page connects one field at a time. Calling `connectJar` again before `disconnect` throws `this page is already connected to the jar`.

The jar waits for the page to connect after it loads, so the field may mount after the page's first render. A page that re-mounts its field during a run calls `disconnect` and then connects the new field. The jar waits up to about 20 seconds for it to connect again, and the events recorded on both fields stay in the step's and the run's events, in order.

## Starting text

The page sets the field's starting text. Use the simplest way that fits the test:

1. **Type it** with a `compose` step, if a user would type it. No page code is needed.
2. **Create the editor with it** when the page loads, for content that was already there, such as an open document. For a few fixed states, serve one page per state and pick it with the `page` override.
3. **Load it with a page step** when many cases need different starting states. Give the page an action, for example `load`, and pass each case's state as the step's `args`. See [cases.md](cases.md#starting-from-existing-content).

Once the field is set up, leave it to the keyboard. If the page writes the field's value back from its own state on every input, as a controlled React `value` prop does, Gboard's composition restarts.

## What gets recorded

`connectJar` listens on the field for `beforeinput`, `input`, `compositionstart`, `compositionupdate` and `compositionend`. Each event record has these properties.

- `type`, `inputType` and `data`.
- `text`, the field's text when the event fired.
- `selection`, the field's selection as `{anchor, focus}` in UTF-16 offsets, or `null` when it is outside the field. Anchor and focus keep their direction.

`beforeinput` and `input` records also have these.

- `isComposing` and `cancelable`.
- `targetRanges`, when the browser supports it. Each range is `{start, end}` in UTF-16 offsets, or `null` for a range outside the field. No ranges gives `[]`.
- `defaultPrevented`, read by a zero-delay timer after the whole dispatch. Until then it is absent. Absent means unknown, never `false`.

A property that throws when read is recorded as `null`.
