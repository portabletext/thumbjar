---
'thumbjar': patch
---

fix: retry a failed Japanese keyboard setup on Android

`thumbjar ci android retry` now retries once on a fresh emulator when Gboard's Japanese keyboard setup failed on a reachable device, as it already does when the Japanese dictionary never loads.
