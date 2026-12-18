---
'thumbjar': minor
---

feat: read the project's device and keyboard with jarTarget()

A test file can call `jarTarget()` from `thumbjar/vitest` to get its `jarProject` project's device, keyboard and, on Android, layout, typed so that checking `device` narrows it: `const enterTest = jarTarget().device === 'ios' ? test.fails : test`. It works at the top of a test file, while Vitest collects it, and inside tests; importing `thumbjar/vitest` reads nothing. It replaces a hand-made `provide` in the config and `inject` in the test. Called in a config file, or when the metadata is missing or not one this thumbjar supports, it throws saying why. Once thumbjar's global setup has passed, the values match what `thumbjar run` prepared. Nothing else changes.
