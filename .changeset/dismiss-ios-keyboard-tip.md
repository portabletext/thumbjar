---
'thumbjar': patch
---

fix: dismiss the keyboard switching tip during the iOS key-map walk

The walk dismisses the switching sheet once, waits for it to close and reads the uncovered keys before tapping. If the sheet returns, the walk stops and reports the read. Unrelated Continue buttons are left alone.
