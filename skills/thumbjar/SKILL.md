---
name: thumbjar
description: Write, run and debug thumbjar device tests against real Android (Gboard) and iOS (iOS Simulator) keyboards. Use when a project depends on thumbjar and you need to add or fix a `jar(context)` test, run one with `npx thumbjar run … -- <command>`, inspect `out/` (`verdict.json`, `timing.txt`, `phases.log`, logs), or run Android or iOS tests in GitHub Actions when this host cannot run the device.
---

# thumbjar

Nothing is simulated except the finger.

thumbjar is a library and CLI that taps keys on Gboard in an Android emulator or the iOS keyboard in the iOS Simulator into a page you build, and returns the text, selection and recorded key, input and composition events to your test. Its Vitest adapter is `thumbjar/vitest`; `openJar` from `thumbjar` runs under any test runner or none.

For native selection, use `.thumb.doubleTap(at)` and assert that step's `selectionAfter`. A double tap that selects no text fails its step ("selected no text") and is not repeated; the iOS simulator sometimes does that. Follow with `.tapPage(selector)` for a page control, not a native menu item. A menu or keyboard over its middle refuses the tap; a trusted pointerdown confirms arrival, not activation.

## Check the installed version first

This skill is not versioned with the package. Before relying on any command, option or API, check what the consumer repo has installed:

```sh
npx thumbjar --help
node -p "require('thumbjar/package.json').version"
cat node_modules/thumbjar/README.md
```

Full docs live in the thumbjar repo at that version's tag: `https://github.com/portabletext/thumbjar/tree/v<version>/docs`. When the installed version disagrees with this skill, the installed version wins.

## Decision flow

1. **Write or change the test.** See [references/writing-tests.md](references/writing-tests.md).
2. **Check the project's platform** (`device` in `jarProject`: `'android'` or `'ios'`).
3. **Can this host run that platform?**
   - **Android:** run `npx thumbjar setup android` (supported on macOS arm64 and Linux x86_64; needs Java 17+, Android SDK command-line tools, `unzip` and `/dev/kvm` on Linux). If setup succeeds, run `npx thumbjar run --device android … -- vitest run <file>` locally (see [references/running.md](references/running.md)). If `/dev/kvm` or the Android SDK is unavailable (common in containers and sandboxes), use CI (step 4).
   - **iOS:** needs macOS with a full Xcode, an installed iOS runtime and `webdriverio`. On a Mac, run `npx thumbjar setup ios` then `npx thumbjar run --device ios … -- vitest run <file>` (see [references/running.md](references/running.md)). On Linux or any non-macOS host, use CI (step 4).
4. **Run in CI when this host cannot run the device.** Ask the user before pushing, then dispatch the Android (`ubuntu-latest`) or iOS (`macos-15`) workflow and download its `out/` artifact. See [references/ci.md](references/ci.md).
5. **Read the result** from `out/verdict.json` first, then `phases.log` and `timing.txt`. See [references/results.md](references/results.md).

For iOS only, match `--form` to the project's `form`. The default is `phone` (iPhone). For `tablet` (iPad Pro 11-inch, `en-US`, portrait; a landscape simulator is refused), run `npx thumbjar setup ios --tablet` to add `thumbjar-tablet`, then use `--form tablet`. A `THUMBJAR_IOS_UDID` override must match. Run one simulator at a time. Read `ranOn.model` for the exact model.

## Commands

```sh
npx thumbjar setup android             # check host; install pinned emulator, API 36 image, thumbjar AVD
npx thumbjar setup android --with-kvm  # Linux CI only: open /dev/kvm via sudo -n udev rule
npx thumbjar setup ios                 # macOS: create thumbjar simulator, install pinned Appium + XCUITest
npx thumbjar run --device <android|ios> --keyboard <tag> --page <file.html> \
  [--layout <name>] [--port 8765] -- <command...>
npx thumbjar run --device <android|ios> --keyboard <tag> --url <url> \
  [--server '<command>'] [--layout <name>] -- <command...>   # a page a dev server serves
npx thumbjar serve <dir> [--port 8765] # serve a built page directory, to open the page yourself
```

## Rules

- Never report a test as passed unless `out/verdict.json` from this run lists it with `"outcome": "passed"` (or `"expected failure"` for `test.fails`). An exit code, log line or green workflow alone is not a pass.
- If the test could not run (no device, no workflow, no `gh` auth, no artifact), report it as **blocked**, with the reason.
- Separate possible page failures (`failed`, unless the call's state is `case-mistake` or the reason starts `Malformed step`, which are mistakes in the case) from infrastructure (`inconclusive`, `device offline`, `driver fault`, failed preparation). See [references/results.md](references/results.md).
- Never loosen an assertion or manually rerun a failing test to get a pass; a failed assertion is a result about the page.

## References

- [references/writing-tests.md](references/writing-tests.md): `jarProject`, `jarTarget()`, `connectJar`, `jar(context)` steps, `expectFailure`, Android vs iOS differences, assertions.
- [references/running.md](references/running.md): `thumbjar setup`, `thumbjar run` and its flags, device selection, retries, `thumbjar serve`.
- [references/results.md](references/results.md): `out/` layout on Android and iOS, reading `verdict.json`, classifying failures.
- [references/ci.md](references/ci.md): Android and iOS GitHub Actions steps, dispatching and downloading artifacts via `gh`.
