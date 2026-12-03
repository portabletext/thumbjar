---
'thumbjar': patch
---

fix: `thumbjar run` prints a short summary in a terminal and keeps the full log in `out/`

In a terminal, `thumbjar run` printed every `PHASE` line and all of preparation's output, the diagnose dump among it, before Vitest's report. It now prints one line per stage you wait on, the device, preparation and the test file, and sends preparation's output to `prepare.log` in `out/` instead. Only the lines that say a stage went as it should are kept back, so failures are still printed in full: a failed preparation prints its reason and everything it wrote to `prepare.log`, and a failed run names the `out/` directory holding the detail. Output off a terminal, in CI and through a pipe, is unchanged.
