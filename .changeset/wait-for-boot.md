---
'thumbjar': patch
---

fix: wait for the device to finish booting before preparing it

`thumbjar prepare` now waits until `getprop sys.boot_completed` prints `1` before it reads or changes anything on the device, the Japanese boot capture included, and fails when it has not finished booting after 360 seconds, naming the device when adb reports its serial. The wait comes out of the prep's existing time limit. adb lists an emulator as `device` well before Android finished booting, and prepare then failed in confusing ways.
