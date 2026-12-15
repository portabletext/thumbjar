---
'thumbjar': major
---

feat!: `thumbjar run` stops itself after 195 minutes, and the run budget exports are removed

`thumbjar run` stops itself after 195 minutes, its retry included, and closes the device it booted. Give the run step one fixed `timeout-minutes: 200` in place of one computed from how many tests the file holds:

```yaml
# Before
strategy:
  matrix:
    include:
      - {keyboard: ja, runMinutes: 62}
      - {keyboard: en, runMinutes: 50}
steps:
  - run: >-
      npx thumbjar run tests/${{ matrix.keyboard }}.test.ts --keyboard ${{ matrix.keyboard }}
      --page-dir dist --config vitest.config.ts --project device
    timeout-minutes: ${{ matrix.runMinutes }}

# After
strategy:
  matrix:
    keyboard: [ja-JP, en-US]
steps:
  - run: >-
      npx thumbjar run --device android --keyboard ${{ matrix.keyboard }} --page dist/index.html
      -- vitest run tests/${{ matrix.keyboard }}.test.ts
    timeout-minutes: 200
```

Delete every `// thumbjar-test-count: N` line and any test that checks one. `thumbjar/vitest` no longer exports `countDeviceTests`, `deviceTestFileSeconds`, `prepWorstSeconds`, `runStepWorstSeconds`, `EMULATOR_BOOT_SECONDS` or `FETCH_U2_JAR_WORST_SECONDS`. Remove their imports and the arithmetic built on them. See docs/ci.md.
