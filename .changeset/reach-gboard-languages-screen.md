---
'thumbjar': patch
---

fix: continue Android setup when Gboard reopens on Languages

On Android, `thumbjar run` no longer fails with `no node matching "^Languages$"` when Gboard's settings reopen on the Languages screen, as they can on a reused emulator. Setup continues from there for `--keyboard ja-JP` and for other Gboard languages and layouts.

Setup can press Back up to three times to return from Add keyboard, its language search or the layout chooser. On an unfamiliar screen, setup stops without tapping or pressing Back and saves `out/gboard-missing-languages.xml`. iOS is unchanged.
