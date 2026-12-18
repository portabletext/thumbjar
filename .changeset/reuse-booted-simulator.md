---
'thumbjar': patch
---

fix: thumbjar run reuses a booted iOS simulator it set up earlier

`thumbjar run` read `keyboard-audio` in a way plutil refuses for a boolean, so it never saw a simulator as seeded and shut down and rebooted one that was already set up. An already-booted simulator whose keyboards are settled and whose key clicks are off is now reused, with no shutdown or boot. Upgrading: such a simulator is reused where it was rebooted before. Preparation still runs on it.
