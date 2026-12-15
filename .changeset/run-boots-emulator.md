---
'thumbjar': minor
---

feat: `thumbjar run` boots the Android emulator and retries once when it fails as infrastructure

`thumbjar run` picks its device: the one `ANDROID_SERIAL` names, else a running emulator of the `thumbjar` AVD, else it boots the `thumbjar` AVD and closes it when the run ends, whether the tests pass or fail, preparation fails or you press Ctrl-C. It never closes a device it did not boot. When it cannot boot, it says whether `emulator` is missing from `PATH` or the AVD does not exist, and how to create it.

If you start the emulator yourself, set `ANDROID_SERIAL` or name its AVD `thumbjar`. With reactivecircus/android-emulator-runner, add `avd-name: thumbjar`.

`thumbjar run` finds `adb` and the emulator in the Android SDK at `ANDROID_HOME` or `ANDROID_SDK_ROOT`, else `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux, and falls back to `PATH`. On Linux with no `DISPLAY` it boots the emulator without a window, and it turns the device's animations off after every boot.

When the emulator never came up, adb lost it, or Gboard's Japanese setup failed or its dictionary never loaded, `thumbjar run` runs once more on a fresh emulator, also outside CI. A test failure on a working device is never retried. The first run's files move to `out/attempt-1/`, except `timing.txt`, `phases.log` and `emulator.log`, which hold both runs. When `out/` is a symlink, only `verdict.json`, `calls.jsonl` and `tests.jsonl` move, and the retry may overwrite the rest.
