---
'thumbjar': patch
---

fix: `thumbjar run` empties `out/` before a run, so it only holds that run's files

`out/` was never emptied, so a test that failed and then passed in a later run kept the earlier failure's `<name>-fail.xml` and screenshot beside the passing run's `<name>.json`, `-keyboard.xml` and screenshots. The files looked like one run but mixed two. `thumbjar run` now empties `out/` under the Vitest root before it writes anything, as test runners usually do, unless `out/` is a symlink, which it leaves as it is. The Android action does not, so its retry still adds to the first run's evidence in the one artifact, and neither does a plain `vitest run`, which the iOS tests use. Artifact names and `verdict.json` are unchanged.
