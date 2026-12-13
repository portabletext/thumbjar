---
'thumbjar': patch
---

fix: keep Safari's one-time tips off without losing iOS sessions

An iOS Simulator run could fail before a test ran, on `the remote debugger did not report any active web applications`. In thumbjar's own CI about one session in ten went that way, and a run that lost its first session reported no test files at all. `thumbjar run` now takes Safari's one-time tips away on the simulator before it starts Appium, rather than having each session launch Safari with an argument list of its own, so the tip still cannot land over the page and swallow the first tap on the field. It needs nothing from you. See [docs/ios.md](https://github.com/portabletext/thumbjar/blob/main/docs/ios.md).
