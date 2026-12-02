# Host setup

thumbjar runs on Linux and macOS. It needs no GNU coreutils.

## What to install

- Node 24 or later.
- The Android SDK, with its `platform-tools` (`adb`) and `emulator` packages. `thumbjar run` finds them in the SDK at `ANDROID_HOME` or `ANDROID_SDK_ROOT`, by default `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux, else on your `PATH`. The other commands, such as `thumbjar prepare`, call `adb` from your `PATH`.
- An API 36 Play Store system image. Play Store images come with Chrome and Gboard.

`thumbjar run` boots the `thumbjar` AVD when no device is running, and closes it when the run ends. Create the AVD once from the API 36 Play Store image, for example on Apple Silicon:

```sh
avdmanager create avd --name thumbjar --package "system-images;android-36;google_apis_playstore;arm64-v8a" --device pixel_6
```

On x86_64, use the `x86_64` image instead. To run on a device you started yourself, set `ANDROID_SERIAL` to its serial, or name its AVD `thumbjar`. See [running.md](running.md#the-device).

## Linux

On Linux x86_64, use an x86_64 emulator image. The emulator needs KVM. See [ci.md](ci.md) for the settings thumbjar's own CI uses.

## macOS

On Apple Silicon, use an ARM64 image. `thumbjar run` starts the emulator with `-gpu swiftshader_indirect` there; pass it yourself when you start one.

Gboard's language download may need a proxy for QUIC on macOS.

## Keyboards

The `keyboard` in `deviceProject` is `'ja'` for Gboard's Japanese QWERTY layout or `'en'` for English. `thumbjar run` adds the Japanese layout for you.
