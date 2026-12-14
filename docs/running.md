# Running tests

The `thumbjar` CLI sets up hosts, serves test pages, prepares an Android emulator or iOS Simulator, runs one test file and collects diagnostics in `out/`.

- `thumbjar setup <android|ios>` prepares your host once per platform (see [host.md](host.md)).
- `thumbjar run <file>` runs one device test file on Android or iOS.
- `thumbjar serve <dir>` serves a built page directory over HTTP, to open it in a browser yourself.

In CI on GitHub Actions, run `thumbjar setup` and `thumbjar run` as plain steps on `ubuntu-latest` (Android) and `macos-15` (iOS); see [ci.md](ci.md).

## thumbjar run

```sh
npx thumbjar run tests/ja-JP.test.ts
npx thumbjar run tests/ios/ja-JP.test.ts --config vitest.config.ts --port 9000
```

- `<file>`: one test file, relative to the working directory.
- `--config`: the Vitest config file (default `vitest.config.ts`).
- `--port`: the HTTP port for the page server (default `8765`). `run` sets `THUMBJAR_PAGE_PORT` to this port for Vitest. On Android, it also forwards the port with `adb reverse` so Chrome on the device reaches `localhost`; on iOS, the simulator reaches the host's `localhost` directly.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/run-dark.svg">
  <img src="../assets/run.svg" alt="thumbjar run stages: pick the device project from the Vitest config, empty out/, pick or boot the device, serve the page, prepare the browser and keyboard, run the file with Vitest, collect diagnostics and close any device it booted.">
</picture>

`run` resolves the Vitest config the same way `vitest run` does (`VITEST=true`, `TEST=true`, `NODE_ENV=test` unless set) and finds every `jarProject` whose files include `<file>`. Exactly one project must match. In that project it collects the file's tests without running global setup, hooks or tests, then closes Vitest. Collection imports the file and runs setup files and top-level code before the device or page is ready, so keep work that needs either in hooks such as `beforeAll`.

The test stage gets 661 seconds per collected test on Android and 1500 seconds per test on iOS (each platform's test timeout), plus startup overhead (see [ci.md](ci.md#time-budgets)). `run` fails before touching any device if no project or more than one matches, if the project's `page` file does not exist, if Vitest cannot import the file or collects no tests, or if config resolution and collection exceed 60 seconds.

The entire `thumbjar run` invocation, including any retry, has a 195-minute ceiling. When it expires, `run` stops the active stage, logs `RUN TIMED OUT`, closes any device it booted and exits with `1`.

`page` and `out/` both resolve against the top-level Vitest `root` (or the working directory), even when a project sets a `root` of its own. `run` empties `out/` at the start of the first attempt so it contains only that run's files. If `out/` is a symlink, `run` leaves it untouched and notes that in `phases.log`.

`run` uses the Vitest installed in the working directory's package and executes only `<file>` in the matched project. It exits with `1` if preparation fails or if it could not close a device it booted; otherwise it exits with the test stage's exit code (or the retry's exit code after a retry).

### What you see

In an interactive terminal, `run` prints one line per stage and then Vitest's reporter output. Preparation's raw output goes to `out/prepare.log` and every `PHASE` line goes to `out/phases.log`. Routine success `PHASE` lines are hidden on a terminal while failures are always shown. If preparation fails, `run` prints the reason followed by `prepare.log`, and any failed run ends by printing the `out/` path. Off a terminal (CI or piped output), `run` prints every line directly.

### The device

| Stage              | Android                                                                                                                                                                                                                                                                                                                                | iOS                                                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Selection order    | 1) `ANDROID_SERIAL` (must appear as `device` in `adb devices`); 2) first running `thumbjar` AVD emulator; 3) boot the `thumbjar` AVD.                                                                                                                                                                                                  | `THUMBJAR_IOS_UDID` (booted or shut down), else a simulator named `thumbjar` (newest runtime if several exist).                                                                                              |
| Reuse condition    | Any online `ANDROID_SERIAL` device or running `thumbjar` AVD is reused.                                                                                                                                                                                                                                                                | Reused only if already `Booted`, its `AppleKeyboards` are settled for the project's keyboard, and `keyboard-audio` is `false`. Otherwise shut down, seeded and booted.                                       |
| Boot command & cap | Boots `thumbjar` AVD (`-no-snapshot -noaudio -no-boot-anim` on the first free console port from `5554`; `-gpu swiftshader_indirect` on Apple Silicon; `-no-window -gpu swiftshader_indirect` on Linux without `DISPLAY`). Up to 360 s to finish booting, wake the screen and disable animations. Output appends to `out/emulator.log`. | Seeds `.GlobalPreferences.plist`, `com.apple.Preferences.plist` and `com.apple.preferences.sounds.plist` while shut down, then runs `xcrun simctl boot` and `xcrun simctl bootstatus -b` (up to 900 s each). |
| Tool lookup        | Uses `adb` and `emulator` from `ANDROID_HOME` / `ANDROID_SDK_ROOT` (`~/Library/Android/sdk` on macOS, `~/Android/Sdk` on Linux), falling back to `PATH`. AVD directory is `ANDROID_AVD_HOME`, else `ANDROID_USER_HOME/avd`, else `~/.android/avd`.                                                                                     | Uses `/usr/bin/xcrun`, `xcode-select -p` for `Simulator.app`, and Appium on `http://127.0.0.1:4723` (reusing a running server or starting `~/.thumbjar/appium/node_modules/.bin/appium`).                    |
| Cleanup            | Closes only an emulator it booted (including on Ctrl-C / `SIGTERM`). Exits `1` if the emulator cannot be closed.                                                                                                                                                                                                                       | Shuts down only a simulator it booted and stops only an Appium it started. Leaves reused simulators and pre-started Appium servers running.                                                                  |

### Preparation

- **Android:** waits up to 360 s for `sys.boot_completed=1`, attempts to disable Play Store updates, waits out post-boot system error dialogs, configures Chrome and Gboard for the project's `keyboard` and optional `layout` (romaji QWERTY for `ja-JP`, keeping `en-US` for the dictionary check), walks Gboard's text layouts if not yet cached, and verifies the page answers HTTP 200.
  - For `ja-JP`, waits up to 360 s after `BOOTED` for Gboard's Japanese dictionary load (on a reused emulator where the boot log may be gone, restarts Gboard and waits for the restarted load), then checks that typing `kyou` offers conversion candidates. If Gboard logs `Failed to load data [Status::MMAP_FAILURE(4)]` and no load follows within 20 s, preparation fails immediately: clear Gboard's data with `adb shell pm clear com.google.android.inputmethod.latin` and run again.
  - For `en-US` with the default layout, runs up to three warm-up attempts typing `hello` + Space into your own page, with `?thumbjar=english-warmup` added to the URL so the page can tell. A page that saves what it is given keeps `Hello`. Preparation fails unless an attempt reads `Hello` back, ignoring case, and every attempt is a line in `out/en-warmup.jsonl`.
- **iOS:** after the simulator boots with the seeded keyboards and silenced key clicks, reads `AppleKeyboards` back from `.GlobalPreferences.plist`, writes `out/sim.txt`, and fails preparation if iOS turned on multilingual typing or changed the keyboard list (other than adding `emoji`). Then disables `ConnectHardwareKeyboard`, opens `Simulator.app` for the active Xcode, and ensures an Appium server answers `http://127.0.0.1:4723/status` (starting the `~/.thumbjar/appium` install with its log in `out/appium.log` if nothing is already listening).

### The retry

When `thumbjar run` booted the device itself, closed it cleanly, and the first run failed due to infrastructure (read from `out/timing.txt`), `run` appends `RETRY` to `timing.txt`, moves the first run's files (except `timing.txt`, `phases.log` and `emulator.log`, which accumulate both runs) into `out/attempt-1/`, and runs once more on a freshly booted device.

| Platform | Conditions that trigger one whole-run retry                                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android  | Emulator never finished booting (`BOOT_RETRY`), `adb` lost the device after boot (`DEVICE_LOST_RETRY`), or Gboard setup or Japanese dictionary load failed on a reachable device (`GBOARD_SETUP_RETRY`, `DICTIONARY_RETRY`). |
| iOS      | Simulator never finished booting (`BOOT_RETRY`), `simctl` no longer listed it as booted (`DEVICE_LOST_RETRY`), or no Safari session opened for any test on a reachable simulator (`NO_SESSION_RETRY`, see below).            |

`NO_SESSION_RETRY` needs all four of these, so that the retry is spent on a WebDriverAgent that never came up rather than on a guess:

- `run` started the Appium server itself, so `out/appium.log` is that server's own log. Against an Appium you started yourself, `run` has no log to read and does not retry.
- That log holds no `POST /session` Appium answered with a 2xx. A run that had to walk the keyboard for its key map opens a Safari session of its own first, so a success there rules this out.
- The run ran something. Under a runner whose adapter writes `tests.jsonl` that means at least one test; without one, at least one call in `calls.jsonl`. Neither means the command failed before it ran anything, which a fresh simulator would not fix.
- Everything it ran ended on a driver fault. Under a runner that is every test, by its own state and the state of its last call, as it has been since 1.2.1: a skipped test and a test that passed without a device call both stop the retry. Without a runner's records it is every call. On iOS a driver fault means a failure before the first step, so one `inconclusive` call is enough to say a session did open.

`run` never retries a test failure on a reachable device, a run on a device it did not boot, a run whose device could not be closed, an interrupted run, or a retry itself.

## thumbjar serve

```sh
npx thumbjar serve dist --port 8765
```

Serves a directory over HTTP (`127.0.0.1`, default port `8765`) with one log line per request. `thumbjar run` serves your page itself, so this is for serving the page on its own, to open it in a browser for instance.

## Artifacts

Each `jar(context).run()` writes to `{project root}/out/<project>/<test name>/<n>/`, where `<test name>` is lowercased and dash-separated (dropping any leading `Scenario: `) and `<n>` starts at `1`. `thumbjar run` empties `out/` at start, so it holds that run's files only.

### Per-call files (`out/<project>/<test name>/<n>/`)

| File                                | Android                                                 | iOS                                                                  |
| ----------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| `<test name>.json`                  | Options, step records and result.                       | Same (plus `firstTap` focus info).                                   |
| `<test name>-keyboard.xml` / `.png` | Keyboard hierarchy and screenshot after loading.        | —                                                                    |
| `<test name>-fail.xml` / `.png`     | Screen hierarchy and screenshot after a failed attempt. | —                                                                    |
| `<test name>*-retry*`               | Artifacts of a driver retry inside `.run()`.            | —                                                                    |
| `<test name>.xml` / `.png`          | —                                                       | Native view hierarchy and screenshot captured when the session ends. |

### Run-level files (`out/`)

**Both platforms:**

- `verdict.json`: every test's outcome, reason, first diverging step, tap counts and artifact paths; see [verdict.json](#verdictjson).
- `calls.jsonl`: one JSON line per device call, written as the call settles, by whichever worker made it; see [the records](#the-records).
- `tests.jsonl`: one JSON line per test, written by the runner's adapter when a test file ends.
- `thumbjar-keys.json`: active keyboard map used by `.type(text)`.
- `thumbjar-session.json`: the device the run prepared, which every case types on; see [the device session](#the-device-session).
- `timing.txt` and `phases.log`: stage timestamps, device check verdicts and retry markers.
- `http.log`, `vitest.log`, `final.png`: page server log, Vitest output and post-test screenshot.
- `prepare.log`: preparation output (written in interactive terminals; printed to stdout off a terminal).
- `attempt-1/`: first attempt's files when `thumbjar run` retried on a fresh device.

**Android only:**

- `emulator.log`: emulator output when `run` booted the AVD.
- `logcat.txt`, `boot-logcat.txt`, `logcat-crash.txt`, `chrome-exit-info.txt`: device logs and Chrome exit info.
- `diagnose.txt`, `gboard-setup.log`, `ja-setup.log`, `ja-dictionary.log`, `en-warmup.log`, `en-warmup.jsonl`: preparation diagnostics.

**iOS only:**

- `sim.txt`: simulator UDID, iOS version, requested keyboards, `AppleKeyboards` after boot and whether they settled (`settled yes|no`).
- `appium.log`, `appium-stdio.log`: Appium server logs when `run` started Appium.

### The device session

`thumbjar run` writes `out/thumbjar-session.json` once the device is ready to type and names it to the command it starts in `THUMBJAR_SESSION`. Every case reads it for the device, the keyboard, the page, the key map and the out directory, so a case types on the device the command around it prepared and not on whatever the environment points at. A command started without `thumbjar run` has no session, and every chain fails saying so.

A command that runs several test workers has them take turns on the device, in the order they ask for it, so two of them never type at once. `thumbjar run` hands the turn out for as long as your command runs.

### The records

A run writes what happened as it happens, in two append-only files, and builds everything it reports from them.

- `calls.jsonl`: one line per `.run()` call, appended by the worker that made it the moment the call settles. Each holds the call's id, name, artifact directory, start and end, platform and keyboard, a one-word `outcome` (`passed`, `failed`, `unsupported` or `driver fault`) with a `note` saying why, and the driver's own state, taps and first diverging step. A case the keyboard cannot drive is an `unsupported` call that never touched the device.
- `tests.jsonl`: one line per test, appended by the runner's adapter when a test file ends. Only the runner knows a test's name, file, state, `test.fails`, duration and first error; each line names the ids of the calls that test made.

Each line is one `write` through `O_APPEND`, so several worker processes append to one file without a lock and without losing each other's lines. A reader skips a line it cannot parse, as a killed worker can leave half of one; a complete record another worker appended behind such a fragment is still read, so one worker dying loses no other worker's call or test.

### verdict.json

Start here when inspecting a run. After your command exits, `thumbjar run` reads `calls.jsonl` and `tests.jsonl` and writes `out/verdict.json` (synchronised via `verdict.json.lock`), keyed by project and test file, with the platform recorded on each entry. Its shape is unchanged: a run under Vitest lists its tests exactly as before. A command run under a runner thumbjar has no adapter for writes no `tests.jsonl`, and the verdict then lists one entry per device call, with an empty `project` and `file`, plus one named `the command the run started` when the command exited non-zero. Global setup deletes any prior `verdict.json`, `calls.jsonl` and `tests.jsonl` at the start of a run.

Each entry records `project`, `platform` (`"android"` or `"ios"`), `file`, `name`, `outcome`, `reason` (for non-passing tests), `firstDivergingStep` (first step whose status was not `'done'`), `taps` (keys tapped and events recorded per step) and `artifacts` (files written before the test file ended; on a timed-out test, files written during later cleanup still exist in `out/` even if absent from `artifacts`). A test that did not run has no `outcome`.

For `inconclusive`, `device offline` and `driver fault`, `reason` is the driver's own reason (or the thrown driver error / timeout abort reason), never a secondary error from the test body. For `failed`, `reason` is the page exception or the first assertion error.

An example from a 2.0.0 run of one file with a passed and an inconclusive test:

```json
{
  "version": 1,
  "thumbjar": "2.0.0",
  "counts": {
    "passed": 1,
    "failed": 0,
    "expected failure": 0,
    "inconclusive": 1,
    "device offline": 0,
    "driver fault": 0
  },
  "tests": [
    {
      "project": "en-US",
      "platform": "android",
      "file": "tests/en-US.test.ts",
      "name": "Scenario: Typing foo",
      "outcome": "passed",
      "taps": [{"keys": 3, "events": 3}],
      "artifacts": [
        "en-US/typing-foo/1/typing-foo-keyboard.xml",
        "en-US/typing-foo/1/typing-foo.json"
      ]
    },
    {
      "project": "en-US",
      "platform": "android",
      "file": "tests/en-US.test.ts",
      "name": "Scenario: Enter after foo",
      "outcome": "inconclusive",
      "reason": "the driver faulted after it sent input, so it was not retried",
      "firstDivergingStep": {
        "index": 0,
        "type": "enter",
        "status": "failed",
        "reason": "Error: tap failed",
        "keys": ["Enter"],
        "events": [],
        "textAfter": "foo"
      },
      "taps": [{"keys": 1, "events": 0}],
      "artifacts": [
        "en-US/enter-after-foo/1/enter-after-foo-fail.xml",
        "en-US/enter-after-foo/1/enter-after-foo-keyboard.xml",
        "en-US/enter-after-foo/1/enter-after-foo.json"
      ]
    }
  ]
}
```
