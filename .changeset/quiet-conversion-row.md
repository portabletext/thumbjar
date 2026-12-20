---
'thumbjar': minor
---

feat: let a test expect Gboard's conversion row to disappear

Use `expectConversionRowGone(context)` from `thumbjar/vitest` in a `test.fails` test on Android. It matches only when the conversion row is no longer shown for a Japanese reading that the page still records as composing. A missing word in a visible row or a missing candidate on iOS remains a fault. A `conversion-row-gone` call that no test expects fails the file in every test.
