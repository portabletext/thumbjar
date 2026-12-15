---
'thumbjar': major
---

feat!: `thumbjar run` takes the device, keyboard and page as flags and runs your command

`thumbjar run` no longer runs a test file for you. Name the device, keyboard and built page file as flags, then put your own command after `--`: `vitest run`, `node --test` or a script of your own. It prepares the device, serves the page's directory, runs your command and exits with the command's status.

```sh
# Before
npx thumbjar run tests/ja-JP.test.ts --keyboard ja --page-dir dist \
  --config vitest.config.ts --project device

# After
npx thumbjar run --device android --keyboard ja-JP --page dist/index.html \
  -- vitest run --project ja-JP tests/ja-JP.test.ts
```

`--keyboard` takes a regional tag, `ja-JP` or `en-US` instead of `ja` or `en`. `--page` names the page file inside the directory `--page-dir` named. `--config` and `--project` go to your own command after `--`. `--layout` names a Gboard layout. `--out-dir` has no replacement: diagnostics go to `out/` under the directory you start `thumbjar run` in.

`thumbjar run` empties `out/` before it starts, so the directory holds only that run's files. Move anything you keep there somewhere else first. When `out/` is a symlink, it removes only `verdict.json`, `calls.jsonl` and `tests.jsonl` and leaves the rest. A page that does not answer fails the run with `PREP FAILED: no test page at <url>, see http.log` before your command starts.

`thumbjar prepare` is no longer a command you run: `thumbjar run` prepares the device.
