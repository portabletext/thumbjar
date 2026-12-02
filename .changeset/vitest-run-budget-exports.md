---
'thumbjar': major
---

feat!: export only the run budget from `thumbjar/vitest`

`thumbjar/vitest` no longer exports `deviceTestFileSeconds`,
`prepWorstSeconds`, `EMULATOR_BOOT_SECONDS` or
`FETCH_U2_JAR_WORST_SECONDS`. Use `runStepWorstSeconds(keyboard, testCount)`
for one `thumbjar run`'s cap, and `countDeviceTests(source)` to count a
file's tests.
