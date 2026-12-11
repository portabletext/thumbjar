---
'thumbjar': patch
---

fix: commit a half-typed Japanese word on iOS only when one is open

On iOS, a Japanese `.space()` after `.keys` now taps Return only while the word is still being composed, instead of every time, so it no longer adds a line break after a word that is already committed.
