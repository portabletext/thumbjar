---
'thumbjar': minor
---

feat: type any character the iOS simulator keyboard has a key for

On iOS, `.type(text)` now runs instead of skipping the test. Before the first test, `thumbjar run` taps through the keyboard's letter, number and symbol pages once to learn what each key types, and keeps that map in `~/.thumbjar` for later runs on the same simulator runtime. `.type` then types any character the keyboard has a key for, in the case given:

```ts
await jar(context).thumb.type('the 1?').run()
```

A character the keyboard has no key for fails the call before Safari opens, naming the character. On `ja-JP`, `.type` with letters is still skipped, as on Android: pass the romaji to `.keys`.
