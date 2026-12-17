---
'thumbjar': minor
---

feat: pin a known page crash in a `test.fails` test with `expectPageException`

`expectPageException(context, /removeChild/)` from `thumbjar/vitest` starts a chain like `jar(context)`. When its call ends on a page exception whose message matches, the test is an expected failure, the test file passes, and the verdict and job summary show the message.

Use it only in a `test.fails` test, as the test's last awaited call. Any other ending fails the test file: an exception that does not match, another call after it, a call a timeout cut off, or a chain never run or awaited. A test that uses it must not use `retry` or `repeats`; the file fails and says so, even if the test catches the refusal and skips. A skip does not hide a call that finished: it is judged as if the test had ended there, and only a call skipped for a case the keyboard cannot drive, or a chain never run, leaves the declaration undecided. When the bug is fixed, the call completes and the test is reported as an unexpected pass, `failed` in the verdict.

A `test.fails` test without `expectPageException` fails its file when the page throws, as before.
