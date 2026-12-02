---
'thumbjar': major
---

feat!: derive Android action inputs from the project

The `portabletext/thumbjar/android` action, referenced as `@v2`, now takes only `test`, `working-directory`, `config` and `api-level`. The keyboard and page come from the device project in `config` that includes `test`.

The action runs the `thumbjar` your package installs, so upgrade the `thumbjar` dependency to 2.x, and update your lockfile, in the same change that moves the action to `@v2`. With `thumbjar` still at 1.x, the v2 action cannot retry a failed run or upload its diagnostics.

To migrate a workflow, upgrade `thumbjar`, then remove these inputs from the action step:

- `keyboard`, `project` and `page-dir`: the device project gives the keyboard and the page.
- `out-dir`: the diagnostics go to `out/` under the Vitest root, and the action uploads that directory.
- `artifact-name`: the artifact is named `thumbjar-android-<test>-api<api-level>-<run attempt>`, with each `/` in `test` and each character an artifact name cannot hold replaced by `-`, for example `thumbjar-android-tests-ja.test.ts-api36-1`. Update anything that downloads the artifact by name.
- `emulator-build`: the action always installs the emulator build this release pins, after checking its archive's size and SHA-256.

```yaml
# Before
- uses: portabletext/thumbjar/android@v1
  with:
    test: tests/ja.test.ts
    keyboard: ja
    project: ja
    page-dir: dist

# After
- uses: portabletext/thumbjar/android@v2
  with:
    test: tests/ja.test.ts
```

`thumbjar run` no longer accepts `--keyboard`, `--page-dir`, `--project` or `--out-dir`, and fails on them like on any unknown flag.
