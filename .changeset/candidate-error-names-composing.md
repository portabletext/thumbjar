---
'thumbjar': patch
---

fix: name the composing text when Gboard does not offer a compose step's candidate

When Gboard does not offer the candidate a compose step commits, the error now says what the field held once the step's letters were typed, as in `Gboard did not offer the candidate '今日' in step 1 with 'みょう' composing, candidates [...]`, and the `typed` progress line says it too. A fault reading `with 'きょう' composing` means the letters went in right and the text changed afterwards; `with 'みょう' composing` means a letter tap landed on the wrong key. Until now only the candidates were named, and the step's screenshot and records are overwritten by the next run under the same name, so a one-off failure could not be told apart.
