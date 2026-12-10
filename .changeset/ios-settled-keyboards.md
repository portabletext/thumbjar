---
'thumbjar': patch
---

fix: fail an iOS run whose keyboard list iOS rewrote after the boot

`thumbjar run` reads the simulator's keyboard list back once it is up, and fails before any test types when iOS has changed it: multilingual typing turned on, a keyboard added that thumbjar did not ask for, one of the run's own gone, or a list it could not read at all. The failure names both lists, as in `iOS turned multilingual typing on. AppleKeyboards is [en_US@sw=QWERTY;hw=Automatic;ml=1, da_DK@ml=1], and thumbjar set up [en_US@sw=QWERTY;hw=Automatic].` A run that would otherwise have typed on those keyboards failed somewhere further on, as a result about your page. A booted simulator in that state is shut down and its keyboards written again instead of being reused. The emoji keyboard iOS adds on its own is left alone, and `sim.txt` gains a `settled` line.
