---
'thumbjar': patch
---

fix: fail a test that never awaits `.run()`, also when the run fails at once

A test that calls `jar(context)…run()` without awaiting what it returns now always fails with "started `.run()` without awaiting what it returns. Await what `.run()` returns." Before, a run that failed immediately, such as one in a file outside a `jarProject` project, let the test pass and left its error unhandled.
