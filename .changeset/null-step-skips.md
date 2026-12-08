---
'thumbjar': patch
---

fix: skip an Android test whose steps include null, instead of failing it with a TypeError

On Android, `null` in a run's steps threw a `TypeError` before the steps were checked. The test is now skipped with a note that names the step, as on iOS and as for any other step that is not a step.
