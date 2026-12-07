---
'thumbjar': major
---

feat!: `thumbjar run` counts the file's tests and sets its own deadline

`thumbjar run` asks Vitest for the tests in the file it runs, so `test.for` and `test.each` tables, tests made in a loop and tests inside `describe` all count. Delete every `// thumbjar-test-count: N` line and any test that checks one against Vitest's collection.

`thumbjar run` also stops itself after 195 minutes, its retry included, and closes the emulator it booted. Give the run step one fixed `timeout-minutes: 200` in place of a computed one:

```yaml
# before
strategy:
  matrix:
    include:
      - {lang: ja, runMinutes: 199}
      - {lang: en, runMinutes: 221}
steps:
  - run: npx thumbjar run tests/${{ matrix.lang }}.test.ts
    timeout-minutes: ${{ matrix.runMinutes }}

# after
strategy:
  matrix:
    lang: [ja, en]
steps:
  - run: npx thumbjar run tests/${{ matrix.lang }}.test.ts
    timeout-minutes: 200
```

`thumbjar/vitest` no longer exports `countDeviceTests` or `runStepWorstSeconds`. Remove their imports and the arithmetic built on them.
