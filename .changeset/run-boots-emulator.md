---
'thumbjar': minor
---

feat: boot the thumbjar emulator in thumbjar run when no device is running

`thumbjar run` now picks its device: the one `ANDROID_SERIAL` names,
else a running emulator of the `thumbjar` AVD, else it boots the
`thumbjar` AVD in a window and closes it when the run ends, whether the
tests pass or fail, preparation fails, or you press Ctrl-C. It never
closes a device it did not boot, and ignores every other device. When it
cannot boot, it says whether `emulator` is missing from `PATH` or the
AVD does not exist, and how to create it. If the emulator it booted
cannot be stopped, it says so and exits with 1.

If you start the emulator yourself, set `ANDROID_SERIAL` or name its
AVD `thumbjar` so that `thumbjar run` uses it. With
reactivecircus/android-emulator-runner, add `avd-name: thumbjar`. The
thumbjar Android action is unchanged and needs nothing.
