---
'thumbjar': patch
---

fix: stop turning off Safari's fraud warning on iOS

iOS sessions no longer ask Appium for `safariIgnoreFraudWarning`. With it, Appium updated Safari's preferences at the start of every session, a step with no deadline that took 142 to 424 s on some first sessions after the simulator booted. thumbjar now leaves Safari's fraud-warning setting as the simulator has it: on a fresh simulator the warning is on, as on a phone, so a page on a public host that Safari flags shows Safari's warning instead. A simulator that earlier versions ran on keeps the warning off.
