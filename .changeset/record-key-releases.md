---
'thumbjar': minor
---

feat: record keyup and the code and repeat of key events on the page

Rebuild your page bundle with the updated `thumbjar/page`. `Run.events`, `Run.steps[].events` and failure summaries now include `keyup` events observed on the field. Exact event arrays and counts can change, including larger event counts in diagnostic taps.

Both `keydown` and `keyup` records include the browser's `code` and `repeat`. Update exact object assertions even if you only check `keydown`. thumbjar does not pair events or wait for a release.
