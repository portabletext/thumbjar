---
'thumbjar': patch
---

fix: write GitHub summaries without explicit project wiring

The setup file `deviceProject` adds now appends each test file's outcome counts and table of tests to `$GITHUB_STEP_SUMMARY` when no `summaryFile` is given, so a GitHub Actions run gets them in its job summary without `summaryFile: process.env.GITHUB_STEP_SUMMARY`. A given `summaryFile` still wins, and nothing is written when neither is set.
