---
'thumbjar': patch
---

fix: capture diagnostics when iOS preparation fails

When the iOS simulator's preparation fails, `thumbjar run` now saves a screenshot, the simulator's process list and its Safari and inspector log in `out/` before the run shuts the simulator down, and `out/prep-diagnostics.txt` says how each capture went. The preparation's own failure is unchanged.
