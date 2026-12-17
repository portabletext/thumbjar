---
'thumbjar': patch
---

fix: record what each run ran on in `verdict.json` and the step summary

Each `verdict.json` entry now has a `ranOn` object with the versions read from the run's device: `os`, `build` and `model`, plus `keyboard` (Gboard's version, or the iOS simulator's keyboards), `browser`, `imageTag` and `imageRevision` on Android, or `appium` and, when `run` started Appium itself, `driver` on iOS; a value that could not be read is left out.

The step summary shows them on one `Ran on:` line under its table, such as `Ran on: iOS 26.2 (23C54), iPhone 17, Appium 4.0.0, XCUITest 13.1.3`.
