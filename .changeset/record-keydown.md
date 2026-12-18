---
'thumbjar': minor
---

feat: record the field's keydown in run events

`run.events` and each `step.events` now include the field's `keydown` events, in the order the page saw them, each with `key`, `keyCode`, `shiftKey`, `isComposing`, `cancelable`, the field's `text` and `selection`, and `defaultPrevented` once the dispatch is over. A test that filters events by `type` sees no change. A test that compares a whole event list or counts events now sees the keydowns too.

Only keydowns that reach `connectJar`'s listener on the field are recorded. A listener on an ancestor that stops the event during capture, or one on the field that calls `stopImmediatePropagation()` first, hides it.

On iOS, a step whose keys reach the page only as keydowns the page leaves alone still fails as typing nothing. A key the page cancels in `keydown` counts as handled. iOS can close a composition a second time, with an empty `compositionend`, a moment after the first. If that duplicate end reaches the page after the next step's key, thumbjar can't attribute it to either step, so the run now fails saying so.
