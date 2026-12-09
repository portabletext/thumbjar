---
'thumbjar': patch
---

fix: let the first iOS session wait out the WebDriverAgent launch

The first iOS session on a fresh machine builds WebDriverAgent, which can take several minutes. thumbjar now waits for it instead of starting a second session. iOS tests get 25 minutes each instead of 20, which `jarProject` applies for you. If your CI job runs iOS tests from a clean image, allow it at least 25 minutes per test.
