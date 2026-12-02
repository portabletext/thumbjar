---
'thumbjar': patch
---

fix: fail early, naming the fix, when Gboard's Japanese dictionary file stays broken

Preparing for the Japanese keyboard no longer waits 360 seconds with a generic failure when Gboard logs `Failed to load data [Status::MMAP_FAILURE(4)]` for its `mozcdata-<version>.data` file and loads nothing in the 20 seconds after. It then fails with a message that names the file and the fix: `adb shell pm clear com.google.android.inputmethod.latin`, then run again.
