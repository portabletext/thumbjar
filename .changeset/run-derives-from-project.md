---
'thumbjar': minor
---

feat: derive thumbjar run from the matching device project

`thumbjar run <file> [--config <file>] [--port <n>]` finds the one
Android device project in the Vitest config (`vitest.config.ts` by
default) whose test files include `<file>`. It serves the directory of
that project's page, prepares the device for its keyboard, runs exactly that
file in that project and writes everything to `out/` under the Vitest
root. It fails before any device work when no device project or more
than one includes the file, when the project is iOS, or when the page
is missing.
