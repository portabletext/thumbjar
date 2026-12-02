---
'thumbjar': patch
---

fix: stop `thumbjar run` crashing with `kill EPERM` after the tests pass on macOS

On macOS a run whose tests passed could die with `Error: kill EPERM` right after they finished, exit with status 1, and leave the emulator it booted running. When thumbjar cleaned up the process group of a step that had already ended, macOS reported EPERM where Linux reports ESRCH, and thumbjar treated it as an error. thumbjar now treats both as "nothing left to stop", so the run closes the emulator and exits with the tests' status.
