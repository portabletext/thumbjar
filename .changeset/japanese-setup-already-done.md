---
'thumbjar': patch
---

fix: skip Japanese setup on an emulator that already has it

Preparing for the Japanese keyboard no longer fails with `could not leave QWERTY as the only Japanese layout` on an emulator where an earlier run already set it up. When Gboard's only Japanese layout is already QWERTY, preparation leaves Gboard's settings alone and logs `JA_SETUP already set up` in `ja-setup.log`.
