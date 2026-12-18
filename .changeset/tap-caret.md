---
'thumbjar': minor
---

feat: tap the caret natively with .tapCaret()

`.tapCaret()`, or `{type: 'tapCaret'}` in `.steps(list)`, taps the screen where the field's caret is, on Android and iOS, so the keyboard sees a user's tap at the caret. After a page step loads text, it makes the iOS keyboard read that text: after `.page('load', 'x').thumb.tapCaret()`, `.keys('the')` starts with a lowercase `t` where it started with `T`. The step types nothing and leaves the selection where it was.

It refuses before touching, naming why. Text selected, no caret, an `input` or a `textarea`, a caret off screen or covered, or a page bundling an older `thumbjar/page` is a mistake in the case: the test fails as on a malformed step, the call does not retry it, and `calls.jsonl` records its state as `case-mistake`. When the driver has no reliable place to tap, such as two editors of the field's size, it ends as a driver fault. After the tap it waits until the page sees the touch end in the field, for as long as the attempt or test allows, and fails when the tap was not observed or the selection moved.
