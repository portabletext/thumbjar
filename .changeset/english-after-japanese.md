---
'thumbjar': patch
---

fix: switch Gboard back to English for an English run after a Japanese one

An English run on an emulator that last ran Japanese tests now works. Gboard remembers the last language it showed, so the English warm-up used to type `hello` on the Japanese layout, get `へっぉ`, and fail prep with "none of 3 attempts gave Hello". Each English run now taps Gboard's language key until the English layout shows before it types.
