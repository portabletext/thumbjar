---
'thumbjar': patch
---

fix: confirm the Japanese dictionary on a reused emulator by restarting Gboard

`thumbjar run` for a Japanese test file no longer waits 360 seconds and fails with `Gboard's Japanese dictionary never loaded on this boot` on a `thumbjar` emulator that was already running, whose device log had dropped the earlier load. On such an emulator, when Japanese was already set up, preparation now force-stops Gboard, selects it again and raises it in Japanese, waits for the load Gboard logs after the restart, and checks that the restarted Gboard rebuilt its Japanese session after that load.
