---
'thumbjar': patch
---

fix: claim every call a test made, so the call that ended it decides its verdict

A test whose last call ended before the driver recorded it got its verdict from an earlier call instead, so `verdict.json` could report a test as inconclusive, device offline or a driver fault on the strength of a call it had already recovered from.

- Before: a test that faulted on its first call and then timed out on a second was reported with the first call's reason.
- After: it is reported with the reason its last call ended on.
