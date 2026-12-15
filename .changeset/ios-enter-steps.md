---
'thumbjar': minor
---

feat: run `enter`, `backspace` and page steps on the iOS Simulator

Cases with `.enter()`, `.backspace(times)` and `.page(name, args)` steps run on the iOS Simulator instead of being skipped. `.enter()` taps Return, `.backspace()` taps Delete `times` times, once by default, and `.page()` awaits the action the page registered in `connectJar({actions})` for up to 10 seconds, and each step records what the page did after it.

An unknown action or a handler that throws fails the step as a page exception, as on Android. An action that does not settle within 10 seconds fails the step naming the action.
