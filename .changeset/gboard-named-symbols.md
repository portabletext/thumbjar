---
'thumbjar': patch
---

fix: Japanese Gboard finds `)` and other named symbols without probing the whole panel

On the Japanese Gboard keyboard, typing `)`, `(`, `!` or `^` from the symbol panel now tries the key for that symbol first instead of testing the panel's keys in order.
