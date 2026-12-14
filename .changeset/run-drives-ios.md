---
'thumbjar': minor
---

feat: `thumbjar run` drives the iOS Simulator

`thumbjar run --device ios` runs your command against the iOS Simulator, the one command it already was on Android. Before, it refused iOS: "thumbjar run drives Android only". It enables the keyboard, boots the simulator, opens Simulator.app, starts Appium, serves the page and runs your command, so booting the simulator and starting an Appium server by hand are no longer yours to do.

```sh
npx thumbjar setup ios
npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html -- vitest run tests/ios/ja-JP.test.ts
```

It needs the `thumbjar` simulator and the Appium `thumbjar setup ios` installs, or a simulator of your own in `THUMBJAR_IOS_UDID` and your own Appium answering on port 4723. It installs nothing itself. It shuts down only a simulator it booted and stops only an Appium it started, so a simulator already up with the run's keyboard and an Appium already answering are left running.
