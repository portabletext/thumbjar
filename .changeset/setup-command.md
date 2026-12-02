---
'thumbjar': minor
---

feat: add thumbjar setup to install the emulator and create the thumbjar AVD

`thumbjar setup [--api 36]` gets macOS on Apple Silicon or Linux x86_64
ready to run the emulator. It checks for Java 17 or later and the
Android SDK command-line tools (`sdkmanager`, `avdmanager`) of the SDK
it installs into, and when one is missing prints the command that
installs it and exits 1. It then installs platform-tools and the API 36
Play Store system image for the host's CPU, emulator 37.2.12 (build
16428233, the build the Android action pins, once its archive's size and
SHA-256 match), and creates the `thumbjar` AVD: `pixel_6`, 4096 MB of
RAM, 4 cores and a 512 MB heap, as in CI. Each item already in place
prints ✓ and is left unchanged, so a second run changes nothing. Last,
it checks that `adb` and `emulator` are on `PATH`. See docs/host.md.
