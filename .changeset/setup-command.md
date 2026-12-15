---
'thumbjar': minor
---

feat: add `thumbjar setup` to get a host ready for Android or iOS

`thumbjar setup android` gets macOS on Apple Silicon or Linux x86_64 ready to run the emulator, and `thumbjar setup ios` gets a Mac ready to run the iOS Simulator. Each prints what it checks and installs, and leaves anything already in place as it is, so a second run changes nothing.

```sh
npx thumbjar setup android
npx thumbjar setup android --with-kvm   # Linux CI only
npx thumbjar setup ios
```

Android: setup checks for Java 17 or later, the Android SDK command-line tools and `unzip`, and prints the command that installs any that is missing. It installs platform-tools, the pinned API 36 Google Play system image (about 1.9 GB) and emulator 37.2.12 once their archives match the pinned size and SHA-256, and creates the `thumbjar` AVD in `ANDROID_AVD_HOME`, else `ANDROID_USER_HOME/avd`, else `~/.android/avd`. An existing `thumbjar` AVD on another image stops setup with the command that deletes it; deleting it removes its data and snapshots. `sdkmanager` gets 30 minutes and `avdmanager` 2, and a call that hangs is stopped and named. Allow 128 minutes for the step in CI. On macOS, setup may ask you to accept the Android SDK ARM licence.

On Linux, setup fails when `/dev/kvm` is missing or your user cannot open it, and prints the commands to fix it. `--with-kvm` runs them for you with `sudo -n`, as on GitHub's hosted Ubuntu runners, and does nothing on macOS.

iOS: setup creates the `thumbjar` simulator on the newest iPhone and iOS runtime, and installs Appium and the XCUITest driver into `~/.thumbjar/appium`, leaving your own `~/.appium` alone. It needs a full Xcode, an iOS Simulator runtime and `webdriverio`. See docs/host.md.
