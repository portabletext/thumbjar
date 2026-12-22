# Running thumbjar tests

Full docs at the installed version's tag: `docs/host.md`, `docs/running.md` and `docs/ios.md`.

## Host setup

| Platform | Command                                                      | Supported hosts           | Prerequisites checked                                                                                       | What setup installs/creates                                                                                              |
| -------- | ------------------------------------------------------------ | ------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Android  | `npx thumbjar setup android` (`--with-kvm` on Linux CI only) | macOS arm64, Linux x86_64 | Java 17+, Android SDK `sdkmanager`/`avdmanager`, `unzip`, readable/writable `/dev/kvm` on Linux             | `platform-tools`, pinned emulator, pinned API 36 Google Play image (~1.9 GB), `thumbjar` AVD, verifies packaged `u2.jar` |
| iOS      | `npx thumbjar setup ios` (never `--with-kvm`)                | macOS                     | Full Xcode (`Simulator.app`), installed iOS runtime, `webdriverio` peer dep, `npm` (when installing Appium) | `thumbjar` iPhone simulator on newest runtime, pinned Appium + XCUITest in `~/.thumbjar/appium`                          |

`npx thumbjar setup ios --tablet` also creates or validates `thumbjar-tablet`. Run one simulator at a time.

Items already in place print `✓` and are left untouched. Never pass `--with-kvm` on a developer's machine without asking (it runs `sudo -n` to install a world-writable udev rule for `/dev/kvm`; on personal Linux hosts suggest adding the user to the `kvm` group instead).

If this host lacks `/dev/kvm` or Android SDK (for Android) or is not macOS with Xcode (for iOS), do not work around it: use CI ([ci.md](ci.md)).

## `thumbjar run`

For a connected page already served on port 5173, run `npx thumbjar run --device android --keyboard ja-JP --url http://localhost:5173 -- node explore.mjs`. In the script, import `openJar` from `thumbjar` and use `await openJar({name: 'kyou'}).steps(steps).run()`. Reuse the same steps with `jar(context)` in a matching Vitest project. Enable `timeline: true` on the page and copy the call's `<test name>.timeline.jsonl` before the next run clears `out/`.

```sh
npx thumbjar run --device android --keyboard ja-JP --page dist/index.html \
  -- vitest run tests/android/ja-JP.test.ts
npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html --port 9000 \
  -- vitest run tests/ios/
npx thumbjar run --device android --keyboard en-US --url http://localhost:5173/ \
  --server 'vite --host 127.0.0.1 --port 5173 --strictPort' -- vitest run tests/android/en-US.test.ts
```

Build the page first, or serve it from a dev server with `--url` and `--server`. `thumbjar run` prepares one device for one keyboard and runs the command after `--` on it: it empties `out/` under the working directory, selects or boots the device, serves the directory of `--page` on `--port` (default `8765`) or starts `--server` and waits for `--url`, prepares the browser and keyboard, writes `out/thumbjar-session.json` and starts your command with `THUMBJAR_SESSION` naming it, then collects diagnostics and closes any device it booted.

- **Flags:** `--device android|ios`, `--keyboard <regional BCP-47 tag>`, `--page <built file>` or `--url <http(s) URL>`, optional `--form phone|tablet` (iOS only), `--layout <name>` (Gboard layouts on Android), `--port` (with `--page`) and `--server '<command>'` (with `--url`). The command after `--` is any command: `vitest run <files>`, `node --test`, or a script of your own.
- **Dev server (`--url` + `--server`):** `run` starts the command through the shell, waits for the URL, and fails before the prep if something already answers at the URL, if the command exits first, or if the page answers 400 or above; its output is in `out/http.log`. For Vite pass `--host 127.0.0.1 --port <p> --strictPort` and use `http://localhost:<p>/`. A page reload during a test (an edited file, or a dependency Vite found late: list it in `optimizeDeps.include`) fails the run. Full rules: `docs/running.md` "A page from a dev server".
- **Android (`--url`):** When preparation adds a `thumbjar` query parameter (for example, `/editor?thumbjar=english-warmup`), serve the page with its field connected through `connectJar` at that URL too. Keep the parameter in the browser URL so thumbjar can match the Chrome tab.
- **Exit status:** `1` on preparation failure, 195-minute deadline expiry, or failure to close a booted device; otherwise your command's (or the retry's) exit code. Never treat exit status alone as a pass; read `out/verdict.json` ([results.md](results.md)).
- **Duration:** booting and preparation take minutes (Android `ja-JP` prep cap is ~32 min; a cold iOS WebDriverAgent build takes several minutes inside the 25-min test timeout), and each test gets up to 661 s (Android) or 1500 s (iOS). The command itself has no cap of its own: the 195-minute whole-run deadline bounds it, leaving it ~154 min on Android and ~83 min on iOS. Run with a generous timeout or in the background rather than killing it early.

### Device selection

- **Android:** 1) `ANDROID_SERIAL` (must be online in `adb devices`); 2) first running `thumbjar` AVD emulator; 3) boot the `thumbjar` AVD (headless on Linux without `DISPLAY`). In cases 1 and 2, `ja-JP` runs restart Gboard to reload the dictionary if Japanese is already set up, but not if the run adds it.
- **iOS:** `THUMBJAR_IOS_UDID` must match the requested form. Otherwise use `thumbjar` for `phone` (default) or `thumbjar-tablet` for `tablet` (newest runtime if multiple). Reused only if already `Booted` (a run closes a simulator it booted itself, so two plain runs in a row don't reuse one), its `AppleKeyboards` are settled for `--keyboard`, and `keyboard-audio` is `false`; otherwise shut down, seeded and booted. Preparation still runs on a reused simulator, and stops a Safari already running on it so the tips switch takes effect. Uses any Appium already answering `http://127.0.0.1:4723/status`, else starts `~/.thumbjar/appium` and stops it afterwards.

For a tablet, use `--device ios --form tablet --keyboard en-US` with `vitest run --project ios-tablet-en-US`. Only iPad Pro 11-inch in portrait is supported; a landscape simulator is refused. `ranOn.model` gives the exact model, not the form.

`run` closes only devices (and on iOS, Appium servers) that it started itself.

### Whole-run retry

When `run` booted the device itself, closed it cleanly, and the first attempt failed as infrastructure, it writes `RETRY` to `timing.txt`, moves the first attempt's files to `out/attempt-1/` (keeping `timing.txt`, `phases.log` and `emulator.log` across both runs) and runs once more on a freshly booted device:

- **Android:** `BOOT_RETRY`, `DEVICE_LOST_RETRY`, `GBOARD_SETUP_RETRY`, `DICTIONARY_RETRY`.
- **iOS:** `BOOT_RETRY`, `DEVICE_LOST_RETRY`, `NO_SESSION_RETRY` (no Safari session opened on a reachable simulator, under the four conditions in `docs/running.md` "The retry").

A command whose tests or page failed on a reachable device is never retried (the iOS no-session retry above is the one exception), and a retry is never retried. Do not rerun a failed test manually to get a pass.

### What carries over between tests

The browser is not reset between tests, and thumbjar has no option to reset it or clear its site data. On iOS, Safari keeps running. Durable site data (cookies, `localStorage`, IndexedDB, cache) can survive shutdown and carry over to later tests and to later runs on a reused simulator; `sessionStorage` may carry over while Safari's tab survives. On Android, Chrome is force-stopped at the end of each call, between retry attempts and during preparation, but its site data is not cleared. For a clean start, have the page clear the state it relies on. A different port isolates `localStorage`, IndexedDB and cache but not cookies. See `docs/running.md` "What carries over between tests".

## `thumbjar serve`

```sh
npx thumbjar serve dist --port 8765
```

Serves a page directory over HTTP, to open the page in a browser yourself. `thumbjar run` serves the page itself, and tests need the device session it writes, so your test command is always started by `thumbjar run`.
