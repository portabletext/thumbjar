---
'thumbjar': major
---

fix!: a character the keyboard has no key for skips the test

`.type(text)` with a character the keyboard cannot type now skips the test, with a note naming the character, instead of failing it. A skipped test is not a pass: read `out/verdict.json`, where it has no `outcome`, and pick characters the keyboard has keys for.

```ts
// The iOS keyboard has no key for an emoji, and Gboard none for full-width `！`.
await jar(context).thumb.type('hi 😀').run()
// Skipped: The iOS keyboard cannot drive step 1 (type): '😀' has no key on any page thumbjar can see
```

On iOS the test skips before Safari opens. On Android it skips after the rich-symbol search, and the note names the pages searched.
