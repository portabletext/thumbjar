---
'thumbjar': patch
---

fix: pin the Android action's cache and artifact actions to commits

The Android action now uses `actions/cache` and `actions/upload-artifact` at
fixed commits, like its emulator runner, so a moved tag can't change what runs
in your workflow.
