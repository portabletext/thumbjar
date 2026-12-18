---
'thumbjar': patch
---

fix: iOS preparation restarts Safari so it reads the tips switch

iOS preparation now stops a running Safari once after turning its tips off, so the Safari of a reused or given simulator picks up the switch on its next launch instead of keeping its tips.
