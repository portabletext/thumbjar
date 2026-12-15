---
'thumbjar': patch
---

fix: `thumbjar run` reports only its own run when `out/` is a symlink

A symlinked `out/` kept the `verdict.json`, `calls.jsonl` and `tests.jsonl` of the invocation before it, because `run` left such a directory untouched rather than delete through the link. The new run appended to them, so its verdict counted an earlier run's failures as its own and a passing run could report red. `run` now removes those three files in the directory the link points at before its first attempt, and moves them to `out/attempt-1` before a retry, leaving everything else there as it found it. If one of them is still there when an attempt is about to start your command, because it could not be removed or moved, `run` logs `RECORDS NOT CLEARED` with the file and the error and exits with `1` rather than start a command whose verdict would hold another run's work. Under a symlinked `out/`, `run` never follows a symlink it meets there, so a retry no longer archives through an `attempt-1` that is a link: the link counts as not cleared.
