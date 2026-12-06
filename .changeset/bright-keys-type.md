---
'thumbjar': minor
---

feat: Type symbols from Gboard's discovered keys

A `compose` step with `text` can type symbols that were previously skipped. Use `text: '=€'` on English Gboard or `text: '€℃'` on Japanese Gboard. If there is no key for a character, the step fails and names it. For kana, pass romaji as `letters`.

Allow up to 7 minutes for thumbjar to map the English keyboard on a fresh emulator, or 17 minutes for Japanese. A rich-symbol search takes up to 90 seconds of the 180-second attempt. If time runs out, the error names the character and the pages searched, and the next run reuses the keys found so far.

For a CI run step with one retry, set `timeout-minutes` to `Math.ceil(2 * runStepWorstSeconds(keyboard, testCount) / 60)`, using your file’s test count and importing `runStepWorstSeconds` from `thumbjar/vitest`.
