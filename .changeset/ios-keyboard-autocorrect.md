---
'thumbjar': patch
---

fix: type with autocorrect and predictive text on in the iOS Simulator

iOS tests type with autocorrect and predictive text on, as a person's phone does, so a misspelled word is corrected as it would be there. Before, WebDriverAgent turned both off whatever the session asked for. A test fails before it types if the simulator doesn't turn them on.
