---
'thumbjar': major
---

fix!: pin the Android Play Store system image

Fresh Android AVDs created by `thumbjar setup` now start with a fixed Google Play system image and the Gboard version it ships with. The image download on first setup is about 1.5–1.9 GB, depending on the host and API level. Setup reuses a matching ima