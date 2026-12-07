---
'thumbjar': minor
---

feat: type any character the iOS simulator keyboard has a key for

On iOS, `.type(text)` and `{type: 'type', text}` steps now run, where before the test was skipped. They type any character the simulator's keyboard has a key for, in the case given, including digits and symbols, and tap no Space or candidate after the text. A character with no key fails the call before Safari opens, naming the character. On `ja-JP` the space key types `' '` or `'\u3000'` depending on its label at that moment, and a space it cannot type then fails the step, naming the character and the label. On `ja-JP`, a `.type` with letters is still skipped, as on Android: pass the romaji to `.keys`.

```ts
await jar(context).thumb.type('Hello, World!').run()
```

Each test now switches to the project's keyboard by tapping the globe key until the keys on screen are the Romaji keyboard's for `ja-JP` or the English keyboard's for `en-US`, and fails if they never are.

Set `THUMBJAR_IOS_UDID` to the simulator's UDID from `xcrun simctl list devices booted`. The global setup now requires it: before the first test it taps the keys on the keyboard's letter, number and symbol pages to record what each one types, so the first run on each simulator runtime takes longer. Later runs reuse the recording from `~/.thumbjar`. See docs/ios.md.
