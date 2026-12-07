---
'thumbjar': major
---

feat!: export only the run budget from `thumbjar/vitest`

`thumbjar/vitest` no longer exports `deviceTestFileSeconds`, `prepWorstSeconds`, `EMULATOR_BOOT_SECONDS` or `FETCH_U2_JAR_WORST_SECONDS`. Remove their imports; a CI run step needs one fixed `timeout-minutes`, see `docs/ci.md`.
