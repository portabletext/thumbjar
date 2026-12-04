---
'thumbjar': minor
---

feat: run `page` steps on the iOS Simulator

A case with `{type: 'page', action, args}` steps now runs on the iOS Simulator instead of being skipped. As on Android, each step awaits the action the page registered in `recordInput({actions})` with its `args`, or `null` without them, for up to 10 seconds, and records the field's text, selection, focus, state and events after it.

An unknown action or a handler that throws fails the step as a page exception, as on Android. The message carries the error's stack when Safari gives one. The exception is not retried and fails the test file, also when the test times out while the driver cleans up after it. An action that does not settle within 10 seconds fails the step with a message naming the action.

`enter` and `backspace` steps still skip the case on iOS.
