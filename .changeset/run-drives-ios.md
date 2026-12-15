---
'thumbjar': minor
---

feat: `thumbjar run` drives the iOS Simulator

`thumbjar run --device ios` runs your command against the iOS Simulator. It enables the keyboard, boots the simulator silently, opens Simulator.app, starts Appium, serves the page and runs your command, so booting the simulator and starting an Appium server by hand are no longer yours to do.

```sh
npx thumbjar setup ios
npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html -- vitest run tests/ios/ja-JP.test.ts
```

It uses the `thumbjar` simulator and the Appium `thumbjar setup ios` installs, or a simulator of your own named in `THUMBJAR_IOS_UDID` and your own Appium answering on port 4723. It shuts down only a simulator it booted and stops only an Appium it started. `en-US` and `ja-JP` are the keyboards on iOS.

Tests type with autocorrect and predictive text on, as on a phone, and fail before typing if the simulator does not turn them on. Safari's and iOS's one-time tips are closed before the first key, so a fresh simulator types into the field. A step whose keys reach the page as nothing fails naming those keys. The run waits up to 30 seconds for Safari's page and the first session waits out the WebDriverAgent build, so iOS tests get 25 minutes each: allow that in CI on a clean image.

A run fails before any test types when iOS has rewritten the keyboard list after boot, naming both lists. The Japanese keyboard works on a simulator set to Japanese. See docs/ios.md.
