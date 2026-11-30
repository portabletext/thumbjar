---
'thumbjar': patch
---

fix: warm up the configured page instead of editor.html

`thumbjar run` and `thumbjar ci android run` now prepare the device against the `pageUrl` of the project given by `--project`, read from the Vitest config given by `--config`, instead of always `/editor.html`. They read it before any device work, in a separate process with the environment `vitest run` sets (`VITEST` and `TEST` set to `true`, `NODE_ENV` to `test` unless set), without running global setup or tests, and fail when the config has no such project, the project has no `pageUrl`, or Vitest does not resolve the config within 60 seconds. `runStepWorstSeconds` includes the read. A page with another name, such as `dist/index.html`, now works without other changes.
