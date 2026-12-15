---
'thumbjar': patch
---

fix: stop `thumbjar run` before the command when its page does not answer

`thumbjar run` now checks that the page it serves answers 200 before it prepares the device. When it does not, the run fails with `PREP FAILED: no test page at <url>, see http.log` and starts no command.
