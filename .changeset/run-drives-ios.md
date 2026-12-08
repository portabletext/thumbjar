---
'thumbjar': minor
---

feat: `thumbjar run` drives iOS projects

`thumbjar run tests/ios/ja-JP.test.ts` now runs a file in a project with `device: 'ios'`, the one command it already was on Android. Before, it refused one: "thumbjar run drives Android only". It enables the project's keyboards, boots the simulator, opens Simulator.app, starts Appium, serves the page and runs the file, so booting the simulator and starting an Appium server by hand are no longer yours to do.

```sh
npx thumbjar setup ios
npx thumbjar run tests/ios/ja-JP.test.ts
```

It needs the `thumbjar` simulator and the Appium `thumbjar setup ios` installs, or a simulator of your own in `THUMBJAR_IOS_UDID` and your own Appium answering on port 4723. It installs nothing itself. It shuts down only a simulator it booted and stops only an Appium it started, so a simulator already up with the project's keyboards and an Appium already answering are left running.
