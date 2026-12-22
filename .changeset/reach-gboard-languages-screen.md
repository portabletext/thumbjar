---
'thumbjar': patch
---

fix: continue Android setup when Gboard reopens on Languages

On Android, `thumbjar run` no longer fails with `no node matching "^Languages$"` when Gboard's settings reopen on the Languages screen, as they can on a reused emulator. Setup continues from there for `--keyboard ja-JP` and for other Gboard languages and layouts.

When the settings show an unfamiliar screen, setup fails with the reason and saves `gboard-missing-languages.xml` in the output directory, without tapping or pressing Back. iOS is unchanged.
