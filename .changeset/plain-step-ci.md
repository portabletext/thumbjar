---
'thumbjar': major
---

feat!: run thumbjar in CI as plain setup and run steps

The `portabletext/thumbjar/android` GitHub action is removed. Run thumbjar as plain steps after the steps that install your dependencies and build the page:

```yaml
# Before
- uses: portabletext/thumbjar/android@v1
  with:
    test: tests/ja.test.ts
    keyboard: ja
    page-dir: dist
    config: vitest.config.ts
    project: device

# After
- run: npx thumbjar setup android --with-kvm
- run: npx thumbjar run --device android --keyboard ja-JP --page dist/index.html -- vitest run tests/ja.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar, path: out/}
```

Move each input as follows. `test`, `config` and `project` become the arguments of your own `vitest run`. `keyboard` becomes `--keyboard`, with `ja-JP` or `en-US`. `page-dir` becomes `--page`, naming the page file inside that directory. `working-directory` becomes the steps' `working-directory`, with the upload's `path` under it. `artifact-name` is yours to set on the upload step. `out-dir`, `api-level` and `emulator-build` have no replacement: diagnostics go to `out/`, and `thumbjar setup android` installs the API 36 image and the pinned emulator. The action's SDK image cache has no replacement either.

`thumbjar fetch-u2-jar` and the `thumbjar ci android` commands are removed. The uiautomator2 server jar ships in the package, and `thumbjar run` retries once on a fresh emulator when the first one fails as infrastructure. See docs/ci.md.

On Linux, `thumbjar setup android --with-kvm` lets every user open `/dev/kvm`, as the action did. It prints the commands it runs and, when it cannot use `sudo -n`, fails with the commands to run yourself.
