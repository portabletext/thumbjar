# Running thumbjar tests

Full docs: `docs/host.md` and `docs/running.md` in the thumbjar repo at the installed version's tag.

## thumbjar setup android

```sh
npx thumbjar setup android
npx thumbjar setup android --with-kvm   # Linux CI only
```

Runs on macOS arm64 and Linux x86_64 and fails on any other host. It first checks for what it does not install, and lists everything missing with the command that installs it:

- Java 17 or later (`JAVA_HOME`, else `java` on `PATH`).
- The Android SDK command-line tools, `sdkmanager` and `avdmanager`.
- `unzip`, when setup needs to install the pinned emulator or system image.
- On Linux, a `/dev/kvm` this user can read and write.

Then it installs into the SDK (`ANDROID_HOME`, else `ANDROID_SDK_ROOT`, else `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux): platform-tools and the pinned API 36 Play Store system image (about 1.9 GB), the pinned emulator build, and the `thumbjar` AVD. It also checks the uiautomator2 server jar that thumbjar ships. Anything already in place prints `✓` and is left alone, so running it again is safe.

`--with-kvm` installs a udev rule with non-interactive `sudo -n` so every user can open `/dev/kvm`. Use it on GitHub's hosted Linux runners. Don't use it on a developer's machine without asking; there, suggest adding the user to the `kvm` group. On macOS it only prints a note.

If setup fails on the KVM check and `/dev/kvm` does not exist (containers, agent sandboxes, VMs without nested virtualization), this host cannot run the emulator. Go to [ci.md](ci.md).

## thumbjar setup ios

```sh
npx thumbjar setup ios
```

Runs on macOS and fails on any other host. It checks for a full Xcode (not the Command Line Tools), a working `xcrun simctl`, an installed iOS runtime and the `webdriverio` peer dependency, and lists everything missing with the command that installs it. Then it creates `thumbjar`, a simulator on the newest iPhone and the newest installed iOS runtime, and installs the pinned Appium and XCUITest driver into `~/.thumbjar/appium`. Anything already in place prints `✓` and is left alone.

A simulator named `thumbjar` that cannot boot or is not an iPhone stops setup with the `xcrun simctl delete` that removes it; setup deletes none itself.

Then `npx thumbjar run <file>` runs a file in an iOS project: it enables the keyboard, boots the simulator, starts that Appium and runs the file.

## thumbjar run

```sh
npx thumbjar run tests/ja-JP.test.ts
npx thumbjar run tests/ja-JP.test.ts --config vitest.android.config.ts --port 9000
```

- `<file>`: one test file, relative to the working directory. One run runs one file.
- `--config`: the Vitest config, default `vitest.config.ts`.
- `--port`: the page server's port, default `8765`.

Build the page first. `run` loads the config, picks the one device project that includes the file, serves the directory of its `page`, empties `out/` under the Vitest root, chooses or boots a device, prepares the browser and keyboard (Chrome and Gboard on Android, Safari and the simulator's keyboards on iOS), runs the file through Vitest and collects diagnostics into `out/`. It fails before it boots or prepares the device when no project or more than one includes the file, the page file doesn't exist, or Vitest collects no test from the file. Collecting imports the file and runs its setup files and top-level code first, so keep work that needs the device or the page in hooks.

Exit status: `1` when preparation failed or the run hit its own 195-minute limit; otherwise the test stage's status (or `1` when it booted the device and could not close it). After a retry it is the retry's status. The exit status alone is not a verdict; read `out/verdict.json`, see [results.md](results.md).

Runs take minutes: booting, preparation (up to about 15 minutes) and up to 661 seconds per test on Android, 1500 on iOS. Run it in the background or with a long timeout rather than killing it early.

### Device selection

On Android:

1. `ANDROID_SERIAL`, when set. `adb devices` must list it as `device`.
2. A running emulator of the `thumbjar` AVD.
3. Otherwise `run` boots the `thumbjar` AVD, headless on Linux without `DISPLAY`, and closes it when the run ends.

On iOS: the simulator `THUMBJAR_IOS_UDID` names, booted or not, else one named `thumbjar`. A booted one whose keyboards are already the project's is used as it is; any other is shut down, given them and booted.

`run` ignores every other device and never closes one it did not boot. On iOS it also stops the Appium it started, and leaves one that was already answering on port 4723.

### The retry

Only when `run` booted the device itself, and the run failed as infrastructure, `run` runs once more on a fresh one. It appends `RETRY` to `timing.txt` and moves the first run's files to `out/attempt-1/` (except `timing.txt`, `phases.log` and `emulator.log`, which hold both runs).

On Android that is the emulator never finishing its boot (`BOOT_RETRY`), adb losing the device after boot (`DEVICE_LOST_RETRY`), or Gboard setup or its Japanese dictionary load failing on a reachable device (`GBOARD_SETUP_RETRY`, `DICTIONARY_RETRY`). On iOS it is the simulator never booting (`BOOT_RETRY`), simctl losing it after boot (`DEVICE_LOST_RETRY`), or no Safari session opening for any test on a reachable simulator (`NO_SESSION_RETRY`).

A test failure on a reachable device is never retried, nor a run on a device `run` didn't boot, nor a retry. Don't rerun a failed test yourself to get a pass; report the failure.

## thumbjar serve

```sh
npx thumbjar serve dist --port 8765
```

Serves a directory over HTTP, one log line per request. Use it only when you run Vitest yourself on a device `thumbjar run` prepared earlier, or on the iOS Simulator. With a port other than 8765, set `THUMBJAR_PAGE_PORT` to it for Vitest.

## iOS

```sh
npx thumbjar run tests/ios/ja-JP.test.ts
```

Runs a file in an iOS project, the same command and stages as on Android. It needs `thumbjar setup ios` first. See `docs/ios.md` at the installed version's tag.
