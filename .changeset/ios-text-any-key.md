---
'thumbjar': minor
---

feat: type any character the iOS simulator keyboard has a key for

A `compose` step's `text` now runs on iOS, where before the test was skipped. It types any character the simulator's keyboard has a key for, in the case given, including digits and symbols on the keyboard's other pages. `commit` can be `'space'` or `'none'`.

```ts
steps: [{type: 'compose', text: 'Hello, World!'}]
```

Before the first test, the global setup maps the simulator's keyboard in a Safari session of its own and caches the map in `~/.thumbjar` for that simulator's iOS version, so only the first run on each iOS version spends the time to map it. Set `UDID` to the simulator's UDID: the setup reads the simulator's iOS version and enabled keyboards from its files with `plutil`. A character with no key fails the call before Safari opens, naming the character.

Each test picks the keyboard by the keys it shows, Romaji for `ja` and English for `en`, and fails before typing if the globe key never brings that keyboard up.

`letters` is unchanged: lowercase `a` to `z`. On Japanese, letters in `text` are still skipped, as on Android: pass the romaji as `letters`.
