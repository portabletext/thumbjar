---
'thumbjar': patch
---

fix: keep iPad-only keys out of the iOS key map

The iOS key map now leaves out iPad-only controls (tab, caps lock, Hide keyboard, Undo, Redo) before it numbers the keys, so a keyboard page keeps one identity when Undo and Redo move between reads. Where the iPad lists two space nodes at the same place, the map keeps one. Cached iOS key maps are rebuilt on the next run.
