---
'thumbjar': patch
---

fix: stop thumbjar setup's sdkmanager and avdmanager calls when they hang

`thumbjar setup` now gives `sdkmanager` 30 minutes to install platform-tools and the system image, enough for a cold download of the 1.5 GB image and for reading the licences it asks about, and `avdmanager` 2 minutes to create the AVD. A call that runs out of time is stopped, together with every process its launcher started, and setup fails naming it, for example "sdkmanager did not finish within 30 minutes installing platform-tools and system-images;android-36;google_apis_playstore;x86_64". Before, a hung call kept setup, and the Android action, waiting until the job's own timeout. Setup as a whole now takes at most 42 minutes.
