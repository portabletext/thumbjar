---
'thumbjar': patch
---

fix: name the composing text when Gboard does not offer a compose step's candidate

The error now says what the field held once the step's letters were typed, as in `Gboard did not offer the candidate '今日' in step 1 with 'みょう' composing, candidates [...]`, and the `typed` progress line says it too. A fault reading `with 'きょう' composing` means the letters went in right and the text changed afterwards; `with 'みょう' composing` means a letter tap landed on the wrong key.
