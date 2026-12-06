---
'thumbjar': major
---

fix!: pin the Android Play Store system image

`--api` now accepts only 34, 35 and 36, the API levels with a pinned image. Setup stops with a message for any other value.

Fresh Android AVDs created by `thumbjar setup` now start with a fixed Google Play system image and the Gboard version it ships with. The image download on first setup is about 1.5–1.9 GB, depending on the host and API level. On macOS, setup may ask you to accept the Android SDK ARM licence before downloading the image. Setup reuses a matching image and replaces other revisions of that image. An existing `thumbjar` AVD keeps its current Gboard. To get the pinned Gboard, delete that AVD with `avdmanager delete avd --name thumbjar` and run `thumbjar setup` again.

Allow 128 minutes for `thumbjar setup` in CI. The timed stages can take up to 7569 seconds (126 minutes and 9 seconds), including two SDK Manager calls.
