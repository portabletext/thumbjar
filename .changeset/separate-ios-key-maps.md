---
'thumbjar': patch
---

fix: keep iOS key maps apart by simulator device type

The first run for each simulator device type rebuilds the keyboard map. If the device type is missing, unreadable or not a simulator device type identifier, the run notes why and walks the keyboard without reading or writing the cache.
