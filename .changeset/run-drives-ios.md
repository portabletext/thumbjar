---
'thumbjar': minor
---

feat: `thumbjar run` drives iOS projects

`thumbjar run tests/ios/ja-JP.test.ts` now runs a file in a project with `device: 'ios'`. It picks the simulator, enables the project's keyboards, boots it, opens Simulator.app, starts Appium, serves the page and runs the file, the same one command as on Android.

```sh
npx thumbjar run tests/ios/ja-JP.test.ts
```

Before, it failed before any device work: "thumbjar run drives Android only". Enabling the Japanese keyboards by hand with `xcrun simctl spawn … defaults write -g AppleKeyboards`, booting the simulator, opening Simulator.app and starting an Appium server are no longer yours to do.

The simulator is the one `THUMBJAR_IOS_UDID` names, booted or not, else one named `thumbjar`. The run shuts it down only if it booted it. A simulator that is already up with the right keyboards is reused as it is.

Appium is the server already answering on port 4723, if there is one, else the one `thumbjar setup` installs, started with its log in `out/appium.log` and stopped when the run ends. `thumbjar run` installs nothing: with neither a server nor an install, it says so and fails before touching the simulator.

The run retries once when the simulator never booted, when `simctl` lost it, or when the Appium it started opened no session for any test, which `out/appium.log` shows. A test failure is never retried, and neither is a test that faulted after a session opened.

`out/` holds `sim.txt` with the simulator and the keyboards it came up with, `appium.log`, a final screenshot and the `timing.txt`, `phases.log`, `vitest.log` and `verdict.json` an Android run writes.

`thumbjar setup ios` creates the `thumbjar` simulator and installs that Appium.
