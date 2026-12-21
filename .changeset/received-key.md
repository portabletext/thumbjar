---
'thumbjar': patch
---

fix: keep the key map when the page receives a key but drops the input

On iOS, if the page records the expected `keydown` without an insertion on the last tap of `.type()`, the step ends `done`. Check `events` and `stateAfter` for the page's response. If characters remain, the step fails and names the text not typed, without deleting the cached map. Android is unchanged: Gboard's keydowns never name the key, so a tap that types nothing still fails the step and keeps the map.
