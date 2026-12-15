---
'thumbjar': minor
---

feat: ship the uiautomator2 server jar in the package

thumbjar ships the uiautomator2 server jar it installs on the device, its own build of it, so nothing downloads it and `thumbjar fetch-u2-jar` is not needed. The next run installs the jar on the device and `thumbjar setup android` checks it without the network.

Delete `u2.jar` from `node_modules/.cache/thumbjar/` or `$CACHE_DIR/thumbjar/`. If you set `CACHE_DIR`, or cached that directory in CI, only for thumbjar, you can drop that too. The jar adds about 3.7 MB to the installed package, and its licences are in `vendor/u2/NOTICES.txt`.
