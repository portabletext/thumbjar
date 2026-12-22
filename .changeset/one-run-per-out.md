---
'thumbjar': patch
---

fix: protect `out/` while `thumbjar run` is writing to it

On Android and iOS, a second `thumbjar run` for the same `out/` could delete the first run’s files, even if the second run failed to select a device. It now exits with `1`, reports the conflict on stderr and leaves `out/` unchanged. Wait for the first run to finish and try again.

This also covers a symlink to the same directory. Both runs must use a version with this protection, under the same OS user on the same machine, with output on a local filesystem. In containers, they must also share `/tmp` and be able to see the same process IDs. Runs with separate output directories still need separate devices and ports.
