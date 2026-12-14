---
'thumbjar': patch
---

fix: report an openJar run nobody awaited when it fails

A failing `openJar()` run that is never awaited now reaches the process as an unhandled rejection.
