---
'thumbjar': minor
---

feat: type # and * in a compose step's text on Gboard

A compose step's `text` now types `#` and `*` on English and Japanese Gboard, so a test can type Markdown shortcuts such as `# `. On English, `text: '**bold**'` types the whole shortcut. On Japanese, `text` types only the symbols, so the letters go in a separate `letters` step.
