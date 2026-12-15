---
'thumbjar': minor
---

feat: `.type(text)` types any character the keyboard has a key for, in the case given

`.type('Hello World')` types `Hello World` on Android and iOS, with the keyboard's Shift key and symbol pages, in the case you give. In 1.2.1 a `text` step skipped the test on iOS and typed only lowercase letters, `-` and space on Android.

```ts
await jar(context).thumb.type('# **bold** (x)!').run()
```

On English Gboard that covers the letters, the digits and `@ # $ _ & - + ( ) / * " ' : ; ! ? , .`. On Japanese Gboard it covers the number pad and the symbol panel (`# * @ ! ? ~ € £ © ℃ ° …`), and kana go in `.keys` as romaji. On iOS it covers the pages of the simulator keyboard. A space while the Japanese iOS keyboard shows capitals types the space.

A character the keyboard has no key for skips the test with a note naming the character, and a skipped test is not a pass: read `out/verdict.json`, where it has no `outcome`. On iOS the test skips before Safari opens. On Android it skips after a search of Gboard's rich symbol pages that takes up to 90 seconds of the 180-second attempt, and the note names the pages searched. If time runs out, the error names the character and the next run reuses the keys found so far.

The first run maps the keyboard: allow up to 7 minutes on a fresh Android emulator for English, 17 for Japanese. The map is cached for later runs. On iOS, `thumbjar run` maps the simulator's keyboard once per runtime and keeps it in `~/.thumbjar`.
