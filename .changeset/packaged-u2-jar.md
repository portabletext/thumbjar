---
'thumbjar': minor
---

feat: ship thumbjar's own uiautomator2 server jar in the package

thumbjar now ships the uiautomator2 server jar it installs on the device, its own build of it, instead of downloading one during `thumbjar setup` or the first run. You don't need to change anything: the next run installs the new jar on the device, and setup no longer needs the network for it.

You can delete `u2.jar` from `node_modules/.cache/thumbjar/` or `$CACHE_DIR/thumbjar/`. If you set `CACHE_DIR`, or cached that directory in CI, only for thumbjar, you can drop that too.

The jar adds about 3.7 MB to the installed package. Its licences and notices are in `vendor/u2/NOTICES.txt` in the package.
