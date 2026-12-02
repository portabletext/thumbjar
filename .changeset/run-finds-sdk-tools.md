---
'thumbjar': patch
---

fix: find adb and the emulator in the Android SDK in thumbjar run

`thumbjar run` now uses the `adb` and `emulator` of your Android SDK, at
`ANDROID_HOME` or `ANDROID_SDK_ROOT`, or by default at
`~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux, so they no
longer have to be on `PATH`. It falls back to the ones on `PATH`, and
fails naming both places when neither has them. When both have them, the
SDK's `adb` and `emulator` win over those on your `PATH`.
