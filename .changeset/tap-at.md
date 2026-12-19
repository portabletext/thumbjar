---
'thumbjar': minor
---

feat: tap and long-press the text with .tap(at) and .longPress(at)

`.tap(at)` and `.longPress(at)`, or `{type: 'tap', at}` and `{type: 'longPress', at}` in `.steps(list)`, touch the screen natively on the middle of grapheme `at` of the field's text, counting graphemes from 0 as `selectionAfter` does, on Android and iOS. A long press holds for the platform's long press. The page decides where the caret or the selection lands, and the step's `selectionAfter` records it. After `.page('load', 'hello world')`, `.tap(6)` puts the caret at 7 on Android and 6 on iOS. The step waits until the page saw the touch end in the field and then rendered three frames in a row with no selection change, counted from after the finger lifted. That is an observed quiet period, not a signal that the browser finished: a selection change later than that is recorded by the next step.

On iOS, a long press in editable text places the caret, as on a real iPhone. Android selects the word: `.longPress(8)` on `hello world` selects 6–11 on Android and leaves the caret at 11 on iOS.

Each step refuses before touching, failing the test unretried as a mistake in the case, when the field has no grapheme `at`, is an `input` or a `textarea`, or the grapheme is outside the visual viewport or covered. A grapheme the driver cannot place, such as one split across two lines, is a driver fault. Text may be selected before either step, and the selection may still be moving from the step before: a selection change alone does not refuse the touch.
