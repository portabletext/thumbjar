---
'thumbjar': major
---

feat!: replace `recordInput` with `connectJar`, which takes the field and returns `disconnect`

In the page under test, import `connectJar` instead of `recordInput` and pass the field the keyboard types into: a `textarea`, a text `input` or a `contenteditable` element. `field` is required. `getText`, `getState` and `actions` are unchanged.

```ts
// Before
import {recordInput} from 'thumbjar/page'

recordInput({getText: () => field.textContent, actions})

// After
import {connectJar} from 'thumbjar/page'

const disconnect = connectJar({
  field,
  getText: () => field.textContent,
  actions,
})
```

`connectJar` returns `disconnect`. Call it when the field goes away; a page that keeps its field until it unloads can ignore it. In React, return it from the effect that has the mounted editor:

```ts
useEffect(
  () =>
    connectJar({
      field: editorElement,
      getText: () => editorElement.textContent ?? '',
      actions: {load: (text) => setContent(text)},
    }),
  [],
)
```

Calling `connectJar` again before `disconnect` throws `this page is already connected to the jar`.

- `TEXT_FIELD_SELECTOR` is removed. Find the field in your page, for example with `document.querySelector`, and pass it as `field`.
- Events are not printed into a `#log` element. If you want them on the page, render your own diagnostics.
- `window.__state`, `window.__action`, `window.__field` and `window.__selection` are removed, along with their `Window` types. In a test, read `run.text` and `run.state`; in the page, call your own functions.
- An action's handler is typed `(args: Json) => …`: a step without `args` passes `null`, never `undefined`.
