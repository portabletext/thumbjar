---
'thumbjar': patch
---

fix: start the iOS prep failure captures together

After iOS preparation fails, the screenshot, process list and simulator log now start together under the same 60-second deadline. A slow screenshot or process list can no longer delay the start of the log read. `prep-diagnostics.txt` records each capture's elapsed time and when the log first produced output, or whether it produced none.
