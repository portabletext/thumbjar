---
'thumbjar': patch
---

fix: type with autocorrect and predictive text on in the iOS Simulator

iOS tests used to type with autocorrect and predictive text off, so a misspelled word stayed as typed where a person's phone would correct it. Both are now on, and a test fails before it types if the simulator doesn't turn them on.
