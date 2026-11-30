---
'thumbjar': major
---

feat!: replace prefix initialization with page-owned starting state

`runOnDevice` no longer takes `prefix`, and the driver no longer adds a `prefix` search parameter to the page URL on Android or iOS. It opens the URL as given. The page owns the field's starting text: type it with a `compose` step, create it when the page loads, or set it with an action the page defines. thumbjar defines no actions of its own.

To migrate a call with a non-empty `prefix`, move the text into a page step that runs first:

```ts
// Before
await runOnDevice(context, {
  url,
  keyboard: 'en',
  prefix: 'foo',
  steps: [{type: 'enter'}],
})

// After
await runOnDevice(context, {
  url,
  keyboard: 'en',
  steps: [{type: 'page', action: 'load', args: 'foo'}, {type: 'enter'}],
})
```

The page defines the `load` action:

```ts
recordInput({
  field,
  getText: () => field.textContent,
  actions: {
    load: (text) => {
      field.textContent = String(text)
      // Put the caret after the text, where the keyboard types next.
      const selection = window.getSelection()
      selection?.selectAllChildren(field)
      selection?.collapseToEnd()
    },
  },
})
```

- Remove `prefix: ''` from calls that had no starting text.
- The load is `run.steps[0]`, so assertions on the steps after it shift by one.
- A digit the field held before the first step is no longer taken for a mistap. Cases with a page step still skip the digit check.
- The result JSON no longer has a `prefix` field.
