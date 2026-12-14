---
'thumbjar': minor
---

feat: add `openJar`, which types on the device `thumbjar run` prepared without a test runner

`openJar()` from `thumbjar` returns the same chain as `jar(context)`, so a device case can be written for any test runner or for none. Run the command under `thumbjar run`, which prepares the device the chain types on.

Two options say what only the runner around it knows: `signal` aborts the device work in flight when a test times out, and `name` names the call's artifact folder. A step the keyboard cannot drive rejects with the exported `UnsupportedStepsError` before any device work, and its `note` names each step it cannot drive and why.

The test workers of one command take turns on the device, so a command that runs several of them no longer has two typing at once.

A call refuses a session whose turn address answers as anything other than `thumbjar run`. A broken connection to the run fails the call instead of crashing the test process.

Calls and Vitest tests leave JSONL records in `out/`. After your command exits, `thumbjar run` builds `verdict.json` and the GitHub summary from them. Vitest verdicts keep their existing format.
