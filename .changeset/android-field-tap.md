---
'thumbjar': patch
---

fix: tap the field where it is on Android without resizing it

Opening Gboard no longer sets `min-height: 50vh` on your field. For example, typing `ab` into a `textarea` with `height: 30px` and `max-height: 30px` leaves it 30 pixels tall. The tap targets the center of the field instead of landing below it on screens with a bottom inset. iOS still taps the field without resizing it.

Give the Android field at least one CSS pixel of width and height. A smaller field fails a test call without a retry (`case-mistake`). If the driver cannot locate Chrome's web view, the tap fails as a driver fault. If the field cannot be tapped during the English warm-up or the Japanese dictionary check, `thumbjar run` stops before the tests start.
