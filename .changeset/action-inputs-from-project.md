---
'thumbjar': major
---

feat!: `thumbjar run` takes the keyboard and page from the device project

`thumbjar run` takes the keyboard and page from the device project in `--config` that includes the test file, so it no longer accepts `--keyboard`, `--page-dir`, `--project` or `--out-dir`, and fails on them like on any unknown flag. The diagnostics go to `out/` under the Vitest root.
