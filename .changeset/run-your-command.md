---
'thumbjar': major
---

feat!: `thumbjar run` takes the device, keyboard and page as flags and runs your command

`thumbjar run` no longer runs a test file for you. Name the device, keyboard and built page file as flags, then put your own command after `--`: `vitest run`, `node --test`, or a script of your own. It prepares the device, serves the page's directory, runs your command with `THUMBJAR_SESSION` naming the device, and exits with the command's own status. `--page` replaces `--page-dir`, `--layout` takes the Gboard layout, diagnostics go to `out/` under the working directory in place of `--out-dir`, and a Vitest config or project to select goes in your command after `--`.

```sh
# Before
npx thumbjar run tests/ja-JP.test.ts --keyboard ja --page-dir dist \
  --config vitest.config.ts --project device

# After
npx thumbjar run --device android --keyboard ja-JP --page dist/index.html \
  -- vitest run --project ja-JP tests/ja-JP.test.ts
```
