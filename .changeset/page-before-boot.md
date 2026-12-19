---
'thumbjar': patch
---

fix: start the page server before the device boots

`thumbjar run` waits for the page to answer before booting the device, so the server no longer has to start on a busy host just after boot. If the server exits during boot, the run reports it and skips preparation and your command. The `--server` command gets the page port and Android's `adb` path, but not the device identifiers set at boot.
