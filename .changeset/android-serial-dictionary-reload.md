---
'thumbjar': patch
---

fix: reload the Japanese dictionary on a device selected with `ANDROID_SERIAL`

For `ja-JP` runs on a device selected with `ANDROID_SERIAL`, if Japanese is already set up, thumbjar now restarts Gboard and waits for a fresh dictionary load. Previously, preparation could time out if the earlier load had dropped out of the log. If the run adds Japanese, thumbjar still waits for the download without restarting Gboard.
