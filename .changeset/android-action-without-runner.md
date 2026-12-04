---
'thumbjar': minor
---

feat: `thumbjar run` boots a headless emulator in CI and retries once on infrastructure failures

`thumbjar run` now retries once by itself on a fresh emulator when the
emulator it booted never came up, adb lost it, or Gboard's Japanese setup
failed or its dictionary never loaded, also outside CI. A test failure on a
working device is never retried. On Linux with no `DISPLAY` it boots the
emulator without a window, and after every boot it turns off the device's
animations. `runStepWorstSeconds` now counts the run's own boot and close of
the emulator.

Before the retry, `thumbjar run` moves the first run's files to
`out/attempt-1/`, all but `timing.txt`, `phases.log` and `emulator.log`, which
hold both runs, so the retry no longer overwrites the first run's logs and
captures. A boot that runs out of time says whether Android never finished
booting or which command after boot had not returned.

`thumbjar setup` creates the `thumbjar` AVD in `ANDROID_AVD_HOME`, else `avd`
in `ANDROID_USER_HOME`, else `~/.android/avd`, and `thumbjar run` boots it from
there. Before, `avdmanager` put it under `XDG_CONFIG_HOME` when that was set,
as on GitHub's ubuntu-24.04 runners, where setup then failed and the emulator
could not find it.
