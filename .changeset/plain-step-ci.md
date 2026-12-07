---
'thumbjar': major
---

feat!: run thumbjar in CI as plain setup and run steps

The `portabletext/thumbjar/android` GitHub action is gone. Run thumbjar in CI as plain steps instead, after the steps that install your dependencies and build the page:

```yaml
- run: npx thumbjar setup --with-kvm
- run: npx thumbjar run tests/ja.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar, path: out/}
```

To migrate, replace the `uses: portabletext/thumbjar/android@v2` step with these three. Its `test` input becomes `thumbjar run`'s file, `config` becomes `--config`, `api-level` has no replacement since setup always creates an API 36 emulator, and `working-directory` becomes the steps' `working-directory`, with the upload's `path` under it. `thumbjar run` still retries once on a fresh emulator when the first fails as infrastructure. Name the artifact yourself: the action's `thumbjar-android-<test>-api<level>-<attempt>` name is no longer made for you. See docs/ci.md.

`thumbjar setup --with-kvm`, on Linux, lets every user open `/dev/kvm` when yours cannot, as on GitHub's hosted Ubuntu runners. It installs the udev rule the action used with `sudo -n`, prints the commands as it runs them, and checks again. It fails with the commands to run yourself when sudo needs a password or is missing, or `/dev/kvm` is still not usable. Without the flag, setup now fails on Linux when `/dev/kvm` is missing or your user cannot open it, and prints those commands. On macOS the flag does nothing.

`thumbjar setup` now also fetches the uiautomator2 server jar into the package's cache, trying three times. The `thumbjar fetch-u2-jar` command is gone. The driver still fetches the jar on first use when setup has not.

The action's SDK cache is gone, with nothing in its place: on a fresh `ubuntu-latest` runner `thumbjar setup` takes about a minute, most of it the system image's download. The internal `thumbjar ci android` commands are gone too.
