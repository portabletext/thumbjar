---
'thumbjar': minor
---

feat: type symbols from Gboard's discovered keys

Use `compose` with `text: '=€'` on English Gboard or `text: '！「'` on Japanese Gboard. Literal characters are checked against the keys Gboard offers, including Japanese letters and non-ASCII letters on English. A symbol-popup mistap ends the attempt without a retry.

A CI run on a fresh emulator maps the text layouts on every run. Allow up to 7 minutes for the English walk and 17 minutes for the Japanese walk, plus 10 seconds to stop. A step that needs a rich symbol can discover it during the test.

Raise your CI `timeout-minutes` using `runStepWorstSeconds(keyboard, testCount)` from `thumbjar/vitest`. For one retry, allow 199 minutes for the run step with 6 English or 5 Japanese tests. Thumbjar’s workflow gives each job 271 minutes, including setup, the run step and diagnostics.
