---
'thumbjar': major
---

fix!: pin the Android Play Store system image

Android AVDs created by `thumbjar setup` now start with a fixed Google Play system image and the Gboard version it ships with. When upgrading from 1.x, setup stops if your existing `thumbjar` AVD uses a different system image or revision. Follow the delete command printed by setup, then rerun `thumbjar setup` to create an AVD with the pinned image. Deleting the AVD removes its data and snapshots.

The image download is about 1.9 GB. On macOS, setup may ask you to accept the Android SDK ARM licence before downloading the image.

Allow 128 minutes for `thumbjar setup` in CI. The timed stages can take up to 7404 seconds (123 minutes and 24 seconds), including two SDK Manager calls.
