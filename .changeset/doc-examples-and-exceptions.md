---
'thumbjar': patch
---

fix: correct the jarTarget example and the UnsupportedStepsError timing in the docs

The `jarTarget()` example types through `jar(context).thumb.type(...)`, which compiles. `UnsupportedStepsError` and `openJar` say that an Android `.type` character Gboard has no key for rejects only once its key search on the device ends, after earlier steps may have run. The results guide reads a call with state `case-mistake` as a mistake in the case, and the `jarProject` docs give the readiness check of `--url` (any status below 400, no redirect followed) beside the HTTP 200 check of `--page`.
