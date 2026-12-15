---
'thumbjar': patch
---

fix: `thumbjar run` prints a short checklist in a terminal and keeps the full log in `out/`

In a terminal, `thumbjar run` printed every `PHASE` line and all of preparation's output before Vitest's report. It now prints one coloured line per stage you wait on, the device, preparation and the test file, and writes preparation's output to `prepare.log` in `out/`. Failures are still printed in full: a failed preparation prints its reason and everything it wrote to `prepare.log`, and a failed run names the `out/` directory holding the detail. Output off a terminal, in CI and through a pipe, is unchanged.
