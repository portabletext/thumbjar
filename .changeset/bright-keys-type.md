---
'thumbjar': minor
---

feat: Type symbols from Gboard's discovered keys

Use `compose` with `text: '=€'` on English Gboard or `text: '！「'` on Japanese Gboard. If Gboard has no key for a character, thumbjar reports the character and the keyboard pages it searched.

The first run on an emulator takes several extra minutes to map its keys. Later runs reuse that map until Gboard changes or a tap produces unexpected text. If thumbjar reports that the key map is out of date, run it again to rebuild the map.
