---
'thumbjar': patch
---

fix: tap the iOS space key by position when committing a compose step

`commit: 'space'` now taps the center of the space key on the live keyboard, even when its name is a blank on iPad or `次候補` during Romaji conversion. The step still records `space` and taps Return only if the composition stays open.
