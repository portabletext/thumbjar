---
'thumbjar': patch
---

fix: let a Japanese iOS run start

A ja-JP iOS project failed before its first test with "the simulator no longer holds en_US". thumbjar now sets up the English keyboard iOS keeps on a Japanese device, en_JP.
