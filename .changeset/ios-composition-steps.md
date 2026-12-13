---
'thumbjar': patch
---

fix: keep one iOS composition's events in one step

Safari sometimes closes the composition a second time after a Japanese `.pick()` on iOS, with an empty `compositionend` that writes nothing. That extra end used to land at the head of the next step's events, or in no step at all. When it arrives while the run is recording, it now stays with the step that picked the word. An end that arrives after the run has finished recording is still missing from the run.
