---
'thumbjar': patch
---

fix: type a space while the Japanese iOS keyboard shows capitals

Typing a regular space in a `.type` step while the Japanese (Romaji) iOS keyboard showed capitals failed with `KeyUnavailableError`, for example when the text started with a space or hit one after shifting to capitals. That step now types the space.
