---
name: thumbjar
description: Write, run and debug thumbjar device tests, which type on real Gboard in an Android emulator into a web page and assert on what a rich text editor recorded. Use when a project depends on thumbjar and you need to add or fix a runOnDevice test, run one with `npx thumbjar run`, read what a run left in out/ (verdict.json, timing.txt, phases.log, logcat), or run the tests in GitHub Actions when this host cannot boot the emulator.
---

# thumbjar

Nothing is simulated except the finger.

thumbjar is a Vitest library and CLI that taps keys on Gboard in an Android emulator (or the iOS keyboard in the iOS Simulator) into a page you build, and returns the text, selection and every input and composition event to your test. A test is a `runOnDevice` call with a list of keyboard and page steps, and its assertions are about what your editor ended up with.

## Check the version first

This skill is not versioned with the package. Before you rely on a command, an option or an API here, read what the installed version says:

```sh
npx thumbjar --help                          # the usage for this version (it exits 2)
node -p "require('thumbjar/package.json').version"
cat node_modules/thumbjar/README.md
```

The full docs are in the repo at that version's tag: `https://github.com/portabletext/thumbjar/tree/v<version>/docs`.

When they disagree with this skill, the installed version wins.

## Decision flow

1. **Write or change the test.** See [references/writing-tests.md](references/writing-tests.md).
2. **Can this host run the emulator?** Run `npx thumbjar setup`. It first checks for what it cannot install, Java 17+, the Android SDK command-line tools and, on Linux, a `/dev/kvm` this user can open, and fails listing whatever is missing. Then it installs the emulator, platform-tools and system image and creates the `thumbjar` AVD. It only runs on macOS arm64 and Linux x86_64.
   - Setup succeeds: run locally, see [references/running.md](references/running.md).
   - No usable `/dev/kvm`, no SDK route, another platform (agent sandboxes and containers usually land here): do not try to work around it. Use CI, see [references/ci.md](references/ci.md). Ask the user before you push anything.
3. **Read the result** from `out/`, see [references/results.md](references/results.md). Start with `out/verdict.json`.

## Commands

```sh
npx thumbjar setup                 # check the host, install the emulator, image and AVD
npx thumbjar setup --with-kvm      # Linux CI only: lets every user open /dev/kvm with sudo -n
npx thumbjar run tests/ja.test.ts  # run one device test file; writes out/ under the Vitest root
npx thumbjar run <file> --config vitest.android.config.ts --port 9000
npx thumbjar serve dist --port 8765  # serve a page directory when you run Vitest yourself
```

`thumbjar prepare` exists but is internal to `thumbjar run`; don't call it.

## Rules

- Never report a test as passed unless `out/verdict.json` from that run lists it with `"outcome": "passed"` (or `"expected failure"` for a `test.fails` test). An exit code, a log line or a missing failure is not a pass.
- If the test could not run (no device, no CI workflow, no `gh` auth, no artifact), report it as blocked, with the reason.
- Tell a page bug (`failed`) apart from infrastructure (`inconclusive`, `device offline`, `driver fault`, failed preparation). See [references/results.md](references/results.md).
- Don't loosen an assertion to make a device test pass. A failed assertion is a result about the page.

## References

- [references/writing-tests.md](references/writing-tests.md): the device project, `runOnDevice` and its steps, the page side, assertions, the test count rule.
- [references/running.md](references/running.md): `thumbjar setup`, `thumbjar run`, device selection, the retry, `thumbjar serve`.
- [references/results.md](references/results.md): what `out/` holds and how to read a run.
- [references/ci.md](references/ci.md): the GitHub Actions steps, and dispatching CI from a host that cannot run the emulator.
