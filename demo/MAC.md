# Running the demo on a Mac

```sh
demo/mac.sh --check          # about a minute: what is missing, changes nothing
demo/mac.sh                  # PTE page, English Gboard
demo/mac.sh slate ja         # [pte|slate|plain] [en|ja]
```

Needs an Apple Silicon Mac. Run it from a native (not Rosetta) terminal, from anywhere in the repository.

## What it does

The terminal shows one line per phase (Mac ready, Emulator, Build, Keyboard), then one line per scenario: what is typed on Gboard and what the editor ended up holding, then a summary. Everything else, the numbered steps below included, goes to `demo/out/run.log`. Colour and the in-place progress lines appear only on a terminal, and colour not when `NO_COLOR` is set. Every step checks before it acts, so running the script again skips what is already done.

1. **Preflight.** Checks for macOS on arm64, Node 24 or later, pnpm and Java 17 or later (`sdkmanager` needs Java). The Java it checks becomes `JAVA_HOME` for the rest of the run; if `JAVA_HOME` points at an older Java than the one on `PATH`, it stops and says how to fix it. It never installs Homebrew packages. If something is missing it prints the `brew` command and stops.
2. **Android SDK.** Uses `$ANDROID_HOME`, or `~/Library/Android/sdk` when that is unset. It needs the SDK command-line tools, from Android Studio's SDK Manager or `brew install --cask android-commandlinetools`. It installs only what is missing of `platform-tools`, `emulator` and `system-images;android-36;google_apis_playstore;arm64-v8a`. **This step accepts Google's Android SDK licences for you** (`yes | sdkmanager --licenses`), without showing their text. To read and answer them yourself, run `sdkmanager --licenses` first.
3. **AVD.** Creates a Pixel 6 AVD named `thumbjar` with 4 GB RAM and 4 cores, as in CI, if it does not exist yet.
4. **Emulator.** Reuses a running emulator of the `thumbjar` AVD. Any other device, such as a phone on USB or an emulator of another AVD, is left alone, with a one-line note. If no `thumbjar` emulator is running, it starts the `thumbjar` AVD in a visible window with a cold boot and `-gpu swiftshader_indirect`, logging to `demo/out/emulator.log`. It then waits up to 360 s for Android to finish booting.
5. **Build.** Runs `pnpm install` and `pnpm build` for thumbjar at the root. In `demo/` it runs `npm ci` (only when the lockfile changed) and `npm run build`. It copies `page/plain.html` to `page/editor.html` (see below) and fetches the uiautomator2 jar.
6. **Run.** `thumbjar run tests/<page>.<keyboard>.test.ts` from `demo/`. This serves `demo/page`, prepares Chrome and Gboard on the emulator, then types each scenario on Gboard. Watch the emulator window.
7. **Results.** Prints where the results are, then closes the emulator if the script started it: also after a failure or Ctrl-C, which first stops `thumbjar run`. An emulator that was already running, or the device in `ANDROID_SERIAL`, is left running, and the last line says so.

`--check` runs steps 1 to 3 without changing anything. It does not run pnpm, only looks for it on `PATH`. It lists everything that is missing and what a real run would install.

## How long it takes

The first run downloads about 2 to 3 GB: the system image (about 1.5 GB), the emulator, platform-tools and the npm packages. Allow 15 to 30 minutes on a good connection, so **do the first run well before the demo**. After that, the boot takes a few minutes and the build under a minute. Preparation took about a minute in thumbjar's Linux CI; on a Mac with `swiftshader_indirect` it has not been timed. The PTE and Slate `en` files have 6 scenarios, the `ja` files 4 and plain `en` 3. **Time the rehearsal.** If the whole run does not fit the 5-minute slot, start it before you present, or run a file with fewer scenarios.

The script closes the emulator it started when it finishes, so each run boots a fresh one, and the boot counts toward the run's time.

## Where the results go

All in `demo/out/`. The previous run's files are moved to `demo/out/previous-<time>/`.

- `verdict.json`: the outcome of each scenario, and the first step that diverged.
- `*.png`: screenshots of the keyboard and of failures. `final.png` is the screen at the end.
- `run.log`: the script's full output, builds, preparation and Vitest's own report included.
- `phases.log`, `vitest.log`, `diagnose.txt`: what preparation and the tests did. `diagnose.txt` records the Chrome and Gboard versions.

A failing test is a finding about the editor, not a broken setup. The script exits non-zero and points to `verdict.json`.

## Japanese (`ja`) on macOS: the QUIC caveat

On `ja`, Gboard downloads its Japanese dictionary on the emulator during preparation. On macOS that download may need a proxy for QUIC (`docs/host.md`). The symptom is preparation failing with a `PREP FAILED` line about the dictionary; `demo/out/ja-dictionary.log` has the details. CI has never run `ja` on a Mac, so **rehearse `ja` on Tuesday**, and keep `en` as the demo's main path if it fails.

thumbjar waits for the dictionary load of the current boot. The emulator the script starts is always freshly booted. A `thumbjar` emulator that was already running is reused instead, and if it has been running for a while, the load line can already be gone from the log. Close that emulator and run again.

## Why `page/editor.html`

thumbjar 1.x `run` always prepares against `http://localhost:8765/editor.html`: it checks the page loads and, for `en`, types a `hello` warm-up into it. The demo builds `slate.html`, `pte.html` and `plain.html` only, so the script copies the plain `contenteditable` control to `editor.html`, as `.github/workflows/demo.yml` does. The tests themselves still open the page you chose.

## If something fails

The failing phase turns into a ✗ line, followed by the last 30 lines of `demo/out/run.log` and then `Stopped at step N` or `FAILED at step N` and the reason. Fix that and run the same command again; finished steps are skipped. Useful checks:

- `adb devices` lists the emulator as `device`.
- To use a different device on purpose, set `ANDROID_SERIAL=<serial>`. The script then uses exactly that device, and stops if `adb devices` does not list it as `device` (or `offline` while it boots). The script changes its animation settings and thumbjar sets up Chrome and Gboard on it.
- If the emulator window never appears, look at `demo/out/emulator.log`.
