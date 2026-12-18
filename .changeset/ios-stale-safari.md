---
'thumbjar': patch
---

fix: a reused iOS simulator restarts a Safari that predates the tips switch

On a reused iOS simulator, preparation now restarts a Safari that was already running, so it reads the switch that hides its tips. Tests don't see a difference yet, since each test session still relaunches Safari. It is needed before Safari can stay running between tests. Preparation can now fail when the simulator's process list can't be read, or when stopping Safari fails.
