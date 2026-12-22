---
'thumbjar': patch
---

fix: reuse a Gboard layout Android has registered but not enabled

On a reused Android emulator, `thumbjar run --keyboard ja-JP` can now enable Japanese QWERTY when Gboard already lists it but Android has enabled only English. Setup no longer tries to add the same layout again in Gboard settings when it finds a single match.

Setup can also reuse the English keyboard for the Japanese dictionary check and layouts for other languages, such as English Dvorak. iOS preparation is unchanged.
