---
'thumbjar': minor
---

feat: run `enter` steps on the iOS Simulator

Cases with `enter` steps now run on the iOS Simulator instead of being skipped. An enter step taps Return and records what the page did after it. Cases with `backspace` steps are still skipped on iOS.
