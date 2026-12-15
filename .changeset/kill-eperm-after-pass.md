---
'thumbjar': patch
---

fix: stop `thumbjar run` crashing with `kill EPERM` after the tests pass on macOS

On macOS a run whose tests passed could die with `Error: kill EPERM` right after they finished, exit with status 1 and leave the emulator it booted running. The run now closes the emulator and exits with the tests' status.
