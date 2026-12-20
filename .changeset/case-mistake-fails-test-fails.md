---
'thumbjar': patch
---

fix: fail a test whose touch was refused as a case mistake, also under test.fails

A `.tapCaret()`, `.tap(at)` or `.longPress(at)` refused as a mistake in the case now fails its test and its file in `test.fails` tests, in tests that catch the rejection and pass or skip, and when later calls succeed. The verdict and summary quote the refusal. Suites that passed only because a case mistake counted as the expected failure now fail.
