---
'thumbjar': minor
---

feat: setup ios prepares WebDriverAgent to skip the first Xcode build

`thumbjar setup ios` now downloads and validates Appium's prebuilt WebDriverAgent. If either step fails, setup stops with an error. Fix the reported problem and rerun `thumbjar setup ios`.

On iOS 17 or later, the first session uses the prepared runner instead of building WebDriverAgent with Xcode. If you run your own Appium server, nothing changes.

Setup stops before downloading when Node runs as a different architecture than the Mac, such as x64 Node under Rosetta, and asks for a native Node. A failed download never removes an already prepared runner.

Setup reads the Mac's architecture from `sysctl` and stops if it cannot, rather than trusting what a translated Node reports.
