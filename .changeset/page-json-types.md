---
'thumbjar': major
---

feat!: `getState` returns JSON, and `thumbjar/page` exports `Json` and `ConnectJarOptions`

`getState` is typed `() => Json`, so a value JSON cannot hold no longer compiles. A DOM object such as a `Selection` reached the run as `{}` before, since the driver reads the page's state as JSON. Return the parts your test asserts on instead. Readonly arrays and objects are accepted. A value typed by an `interface` is not, since TypeScript gives an interface no index signature; declare its shape with `type`.

```ts
// Before: compiled, and `run.state` was {selection: {}}
connectJar({
  field,
  getText: () => field.textContent,
  getState: () => ({selection: getSelection()}),
})

// After: return JSON the test can assert on
connectJar({
  field,
  getText: () => field.textContent,
  getState: () => ({caret: getSelection()?.focusOffset ?? null}),
})
```

`run.state` and a step record's `stateAfter` are `Json` too.

`thumbjar/page` exports the type `ConnectJarOptions` for the options `connectJar` takes, and the type `Json` for the state `getState` returns and the `args` an action receives. A page in a browser-only workspace types both without importing from `thumbjar`, which pulls in Vitest's types.

```ts
import type {ConnectJarOptions, Json} from 'thumbjar/page'
```
