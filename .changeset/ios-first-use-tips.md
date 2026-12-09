---
'thumbjar': patch
---

fix: get past iOS's one-time tips on a fresh simulator

A simulator nobody has used yet puts one-time tips from iOS and Safari over the keyboard, and every key thumbjar tapped landed on a tip and typed nothing. The run then failed as a result about your editor, such as `iOS keyboard did not offer the candidate '今日', candidates []`. thumbjar now closes those tips before it types.

A step whose keys reach the page as nothing at all now fails naming them, so a dialog that slips past reads as what it is. Nothing in your tests or config changes.
