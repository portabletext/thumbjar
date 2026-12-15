---
'thumbjar': major
---

feat!: replace `recordInput` with `connectJar`, which takes the field and returns `disconnect`

In the page under test, import `connectJar` instead of `recordInput` and pass the field the keyboard types into: a `textarea`, a text `input` or a `contenteditable` element. `field` is required. `getText`, `getState` and `actions` are as before.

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

`connectJar` returns `disconnect`. Call it when the field goes away; a page that keeps its field until it unloads can ignore it. In React, return it from the effect that mounts the editor. Calling `connectJar` again before `disconnect` throws `this page is already connected to the jar`.

`getState` returns `Json`, so a value JSON cannot hold no longer compiles. A DOM object such as a `Selection` reached the run as `{}`; return the parts your test asserts on instead:

```ts
// Before: compiled, and `run.state` was {selection: {}}
getState: () => ({selection: getSelection()})

// After
getState: () => ({caret: getSelection()?.focusOffset ?? null})
```

Readonly arrays and objects are accepted. A value typed by an `interface` is not, since TypeScript gives an interface no index signature; declare its shape with `type`. `thumbjar/page` exports the types `Json` and `ConnectJarOptions`, so a browser-only workspace types both without importing from `thumbjar`.

- `TEXT_FIELD_SELECTOR` is removed. Find the field in your page and pass it as `field`.
- Events are not printed into a `#log` element. Render your own diagnostics if you want them on the page.
- `window.__state`, `window.__action`, `window.__field` and `window.__selection` are removed, with their `Window` types. In a test, read `run.text` and `run.state`.
- An action's handler is typed `(args: Json) => …`: a step without `args` passes `null`.
