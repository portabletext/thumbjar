---
'thumbjar': patch
---

fix: iOS runs no longer play keyboard click sounds

`thumbjar run` turns the simulator's keyboard click sounds off before it boots, so a run on your Mac is silent. A simulator a previous run left clicking is shut down once to silence it, and stays silent after that.
