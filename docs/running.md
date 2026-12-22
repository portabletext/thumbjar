# Running tests

The `thumbjar` CLI sets up hosts, serves test pages, prepares an Android emulator or iOS Simulator, runs your command and collects diagnostics in `out/`.

- `thumbjar setup <android|ios>` prepares your host once per platform (see [host.md](host.md)).
- `thumbjar run … -- <command>` prepares the device and runs your command on it.
- `thumbjar serve <dir>` serves a built page directory over HTTP, to open it in a browser yourself.

In CI on GitHub Actions, run `thumbjar setup` and `thumbjar run` as plain steps on `ubuntu-latest` (Android) and `macos-15` (iOS); see [ci.md](ci.md).

## thumbjar run

```sh
npx thumbjar run --device android --keyboard ja-JP --page dist/index.html -- vitest run tests/ja-JP.test.ts
npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html --port 9000 -- vitest run tests/ios/
npx thumbjar run --device android --keyboard en-US --url http://localhost:5173/ \
  --server 'vite --host 127.0.0.1 --port 5173 --strictPort' -- vitest run tests/en-US.test.ts
```

- `--device`: `android` or `ios`.
- `--form`: iOS only. `phone` (default) selects an iPhone. `tablet` requires an iPad Pro 11-inch in portrait (a landscape simulator is refused) with `--keyboard en-US`. Create it with `npx thumbjar setup ios --tablet`. Run only one simulator at a time.
- `--keyboard`: the regional BCP-47 tag to prepare, such as `en-US` or `ja-JP`.
- `--page`: the built page, relative to the working directory. `run` serves its directory and every case opens this file. For `run`, local assets must resolve within the page's directory, which `run` serves; root-relative URLs resolve from that directory.
- `--url`: the page's `http` or `https` URL, in place of `--page`, for a page a server of your own serves, such as a Vite dev server (see [a page from a dev server](#a-page-from-a-dev-server)). The page must answer with a status below 400; a redirect is not followed. Without `--server`, it must already answer when `run` reaches it.
- `--server`: with `--url`, the command that serves it. `run` starts it through the shell in the working directory, with its output in `out/http.log`, waits until the URL answers and stops it, with every process it started, when the run ends.
- `--layout`: the Gboard layout name on Android, for a keyboard that offers more than one.
- `--port`: with `--page`, the HTTP port for the page server (default `8765`). `run` sets `THUMBJAR_PAGE_PORT` to this port for your command, or to the URL's port with `--url`. On Android, it also forwards the port with `adb reverse` so Chrome on the device reaches `localhost`; on iOS, the simulator reaches the host's `localhost` directly.
- Everything after `--` is your command, run once the device is ready. It can be any command: `vitest run`, `node --test`, or a script of your own.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/run-dark.svg">
  <img src="../assets/run.svg" alt="thumbjar run stages: pick the device, empty out/, serve and check the page, boot the device if needed, prepare the browser and keyboard, run your command, collect diagnostics and close any device it booted.">
</picture>

`run` picks the device, starts the page server if needed and waits for the page to answer before booting the device. With `--page` it waits for the built-in server to announce that it is listening, then checks for HTTP 200. With `--url` alone it checks the existing server without starting one.

`run` then prepares the device, writes [`out/thumbjar-session.json`](#the-device-session) and starts your command with `THUMBJAR_SESSION` naming it. Every `jar(context)` and `openJar()` call in your command reads that file for the device, the keyboard, the page and the key map, so a case types on the device the run prepared.

Your command has no time limit of its own. The whole `thumbjar run` invocation, the retry included, has a 195-minute ceiling, which is what bounds it. When it expires, `run` stops your command, logs `RUN TIMED OUT`, closes any device it booted and exits with `1`. Subtracting the modelled worst-case device work around it leaves a single attempt about 154 minutes on Android and about 83 on iOS. That is a conservative estimate rather than a cap: quicker preparation leaves more, and nothing reserves it for your command (see [ci.md](ci.md#time-budgets)).

`out/` is under the working directory. `run` empties it at the start of the first attempt so it contains only that run's files. If `out/` is a symlink, `run` keeps what it points at and removes only `verdict.json`, `calls.jsonl` and `tests.jsonl` there, the files it reads back to decide the verdict, noting that in `phases.log`. Those three it also moves to `out/attempt-1` before a retry, so each invocation and each attempt is reported on its own. Under a symlinked `out/`, `run` follows no symlink: one it would remove or move, such as `attempt-1` or a record, stays where it is and fails the run as `RECORDS NOT CLEARED`.

If one of those three is still in `out/` when an attempt is about to start your command, because something there could not be removed or moved, `run` does not start it. It logs `RECORDS NOT CLEARED` with the file and the error that left it, and exits with `1` without touching anything else. The records are appended to, so running your command over one would report an earlier run's or attempt's work as this one's. A run stopped or timed out before that writes no `verdict.json` or step summary from such a record.

`run` exits with `1` if preparation fails or if it could not close a device it booted; otherwise it exits with your command's own exit code (or the retry's after a retry).

### A page from a dev server

`run` can test a page Vite, or any other dev server, serves, with no build step. Give it the page's URL with `--url` and the command that serves it with `--server`:

```sh
npx thumbjar run --device android --keyboard en-US --url http://localhost:5173/ \
  --server 'vite --host 127.0.0.1 --port 5173 --strictPort' -- vitest run tests/en-US.test.ts
```

`run` starts the server before booting the device. The 120-second wait is for the URL's port to take a connection. The page check that follows has its own budget: up to six attempts of five seconds each, one second apart. Both waits count toward the whole-run deadline.

On Android, serve the test page with its field connected through `connectJar` even when thumbjar adds a query parameter to the URL you pass to `--url`. For example, if your page is at `/editor`, the `en-US` warm-up opens `/editor?thumbjar=english-warmup` and the `ja-JP` dictionary check opens `/editor?thumbjar=dictionary-check`. Keep the `thumbjar` parameter in the browser URL because thumbjar matches the Chrome tab by its full URL.

The server gets `THUMBJAR_PAGE_PORT` and, on Android, the `PATH` that selects the same `adb` as `run`. It inherits your environment, but `run` does not give it the device's `ANDROID_SERIAL`, `THUMBJAR_IOS_UDID` or `THUMBJAR_IOS_VERSION`. Those values are available to preparation and your command after the device starts.

`run` fails before booting the device, with the reason in `out/phases.log` and any server output in `out/http.log`, when:

- something already answers at the URL before the server starts. The device would reach that server and not yours, so stop it, or leave out `--server` to test it.
- the server exits before the URL answers, for instance because the port is taken.
- the URL answers with 400 or above, or never answers.

If the server exits while the device starts, `run` reports the exit after startup and skips preparation and your command. A device that fails to start, such as a missing AVD, is reported after the page check, so with a slow `--server` that report comes later than before.

For Vite:

- Keep `--strictPort`: without it Vite moves to the next free port when the one you gave is taken, and the URL no longer reaches it.
- Pass `--host 127.0.0.1` and keep `localhost` in the URL. `run` forwards a `localhost` URL's port to an Android device, while Vite's own default address can resolve to IPv6 only.
- A page reload during a test drops the page's connection and fails the run; `run` does not reload it again. Vite reloads the page when you edit a file the page uses, and when it finds a dependency it had not optimized yet. It finds the dependencies your page imports from its HTML at startup, so list any other in `optimizeDeps.include` in your Vite config.
- To test the built page instead of the dev one, serve the build with `--server 'vite preview --host 127.0.0.1 --port 4173 --strictPort'` and `--url http://localhost:4173/`.
- Vite's live reload reaches the device over the page's own port, which `run` forwards. If you move it to another port with `server.hmr`, that port needs its own forwarding on Android (`adb reverse`).

### What you see

In an interactive terminal, `run` prints one line per stage and then your command's own output. Preparation's raw output goes to `out/prepare.log` and every `PHASE` line goes to `out/phases.log`. Routine success `PHASE` lines are hidden on a terminal while failures are always shown. If preparation fails, `run` prints the reason followed by `prepare.log`, and any failed run ends by printing the `out/` path. Off a terminal (CI or piped output), `run` prints every line directly.

### The device

| Stage              | Android                                                                                                                                                                                                                                                                                                                                | iOS                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Selection order    | 1) `ANDROID_SERIAL` (must appear as `device` in `adb devices`); 2) first running `thumbjar` AVD emulator; 3) boot the `thumbjar` AVD.                                                                                                                                                                                                  | `THUMBJAR_IOS_UDID` (must match the requested form), else `thumbjar` for phone or `thumbjar-tablet` for tablet (newest runtime if several exist).                                                                                                                                                                                                                                                                                                                        |
| Reuse condition    | Any online `ANDROID_SERIAL` device or running `thumbjar` AVD is reused.                                                                                                                                                                                                                                                                | Reused only if already `Booted` (for example, left running by an earlier run that seeded it), its `AppleKeyboards` are settled for the project's keyboard, and `keyboard-audio` is `false`. Otherwise shut down, seeded and booted. A run closes a simulator it booted itself, so two plain runs in a row don't reuse one. Preparation still runs on a reused simulator: it rereads the keyboards and writes `out/sim.txt`, and restarts a Safari already running on it. |
| Boot command & cap | Boots `thumbjar` AVD (`-no-snapshot -noaudio -no-boot-anim` on the first free console port from `5554`; `-gpu swiftshader_indirect` on Apple Silicon; `-no-window -gpu swiftshader_indirect` on Linux without `DISPLAY`). Up to 360 s to finish booting, wake the screen and disable animations. Output appends to `out/emulator.log`. | Seeds `.GlobalPreferences.plist`, `com.apple.Preferences.plist` and `com.apple.preferences.sounds.plist` while shut down, then runs `xcrun simctl boot` and `xcrun simctl bootstatus -b` (up to 900 s each).                                                                                                                                                                                                                                                             |
| Tool lookup        | Uses `adb` and `emulator` from `ANDROID_HOME` / `ANDROID_SDK_ROOT` (`~/Library/Android/sdk` on macOS, `~/Android/Sdk` on Linux), falling back to `PATH`. AVD directory is `ANDROID_AVD_HOME`, else `ANDROID_USER_HOME/avd`, else `~/.android/avd`.                                                                                     | Uses `/usr/bin/xcrun`, `xcode-select -p` for `Simulator.app`, and Appium on `http://127.0.0.1:4723` (reusing a running server or starting `~/.thumbjar/appium/node_modules/.bin/appium`).                                                                                                                                                                                                                                                                                |
| Cleanup            | Closes only an emulator it booted (including on Ctrl-C / `SIGTERM`). Exits `1` if the emulator cannot be closed.                                                                                                                                                                                                                       | Shuts down only a simulator it booted and stops only an Appium it started. Leaves reused simulators and pre-started Appium servers running.                                                                                                                                                                                                                                                                                                                              |

### Preparation

- **Android:** waits up to 360 s for `sys.boot_completed=1`, attempts to disable Play Store updates, waits out post-boot system error dialogs, configures Chrome and Gboard for `--keyboard` and the optional `--layout` (romaji QWERTY for `ja-JP`, keeping `en-US` for the dictionary check), walks Gboard's text layouts if not yet cached, and verifies the page answers with a status below 400.
  - If Android has not enabled the requested layout but Gboard lists one matching keyboard with an explicit ID, setup can enable it without opening Add keyboard.
  - For `ja-JP`, waits up to 360 s after thumbjar records `BOOTED` for Gboard's Japanese dictionary to load. On a reused device (`ANDROID_SERIAL` or a running `thumbjar` AVD) with Japanese already set up, the boot log may be gone. thumbjar restarts Gboard, taps an unfocused textarea on a private page and waits for a new dictionary load. The reload screenshots in `out/` show this page. thumbjar then checks on your page that typing `kyou` offers conversion candidates. When this run adds Japanese, it waits for the download without restarting Gboard. If Gboard logs `Failed to load data [Status::MMAP_FAILURE(4)]` and no load follows within 20 s, preparation fails immediately: reset Gboard (including its settings) with `adb shell pm clear com.google.android.inputmethod.latin` and rerun your thumbjar command.
  - For `en-US` with the default layout, runs up to three warm-up attempts typing `hello` + Space into your own page, with `?thumbjar=english-warmup` added to the URL so the page can tell. A page that saves what it is given keeps `Hello`. Preparation fails unless an attempt reads `Hello` back, ignoring case, and every attempt is a line in `out/en-warmup.jsonl`.
- **iOS:** enables English (`en_US`) and emoji for `en-US`, or Romaji, Kana, English (`en_JP`) and emoji for `ja-JP`. After booting the simulator with key clicks silenced, reads `AppleKeyboards` back from `.GlobalPreferences.plist`, writes `out/sim.txt`, and fails preparation if iOS turned on multilingual typing or changed the keyboard list. Then disables `ConnectHardwareKeyboard`, hides Safari's tips with TipKit's switch and stops a Safari already running on the simulator (a reused simulator keeps running, but its Safari doesn't survive preparation), so the next launch reads the switch. Preparation fails if the simulator's process list can't be read. Then opens `Simulator.app` for the active Xcode, and ensures an Appium server answers `http://127.0.0.1:4723/status` (starting the `~/.thumbjar/appium` install with its log in `out/appium.log` if nothing is already listening).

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
- Everything it ran ended on a driver fault. Under a runner that is every test, by its own state and the state of its last call: a skipped test and a test that passed without a device call both stop the retry. Without a runner's records it is every call. On iOS a driver fault means a failure before the first step, so one `inconclusive` call is enough to say a session did open.

`run` never retries a command whose tests or page failed on a reachable device (the one exception is the iOS no-session retry above), a run on a device it did not boot, a run whose device could not be closed, an interrupted run, or a retry itself.

### What carries over between tests

The browser is not reset between tests, so what one test stores in it can still be there for the next.

- **iOS:** Safari keeps running from one test to the next. thumbjar does not clear its site data, so durable data (cookies, `localStorage`, IndexedDB and the cache) can survive shutdown and carry over to later tests and later runs on a simulator `thumbjar run` reuses or is given. `sessionStorage` belongs to a tab, so it may carry over while Safari's tab survives. Each test still opens its own session, loads its own page and attaches to it. If a run is killed in a way that skips its cleanup and leaves the simulator booted, Safari stays running and the next session attaches to it. A normal Ctrl-C or SIGTERM shuts down a simulator the run booted.
- **Android:** Chrome keeps its data too. `thumbjar` force-stops Chrome when a call finishes, between the two attempts of a call that is retried, and during preparation, but it never clears its site data (see [cases.md](cases.md#platform-differences)). The data persists on both platforms; only how long the browser process lives differs.

thumbjar has no option to clear this data. For a clean start, have your page clear the state it relies on when it loads. A different port gives the test its own `localStorage`, IndexedDB and cache, but not its own cookies, because cookies are shared across ports on the same host.

## thumbjar serve

```sh
npx thumbjar serve dist --port 8765
```

Serves a directory over HTTP (`127.0.0.1`, default port `8765`) with one log line per request. `thumbjar run --page` serves your page itself, so this is for serving the page on its own, to open it in a browser for instance.

## Artifacts

Each `jar(context).run()` writes to `out/<project>/<test name>/<n>/` under the working directory, where `<test name>` is lowercased and dash-separated (dropping any leading `Scenario: `) and `<n>` starts at `1`. `thumbjar run` empties `out/` at start, so it holds that run's files only.

### Per-call files (`out/<project>/<test name>/<n>/`)

| File                                | Android                                                 | iOS                                                                  |
| ----------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| `<test name>.json`                  | Options, step records and result.                       | Same (plus `firstTap` focus info).                                   |
| `<test name>-keyboard.xml` / `.png` | Keyboard hierarchy and screenshot after loading.        | —                                                                    |
| `<test name>-fail.xml` / `.png`     | Screen hierarchy and screenshot after a failed attempt. | —                                                                    |
| `<test name>.timeline.jsonl`        | [Recording](#reading-a-timeline) of an opted-in page.   | Same.                                                                |
| `<test name>*-retry*`               | Artifacts of a driver retry inside `.run()`.            | —                                                                    |
| `<test name>.xml` / `.png`          | —                                                       | Native view hierarchy and screenshot captured when the session ends. |

### Reading a timeline

With [recording enabled](page.md#recording-a-timeline), look next to `<test name>.json` for `<test name>.timeline.jsonl`. For `openJar()`, the test name comes from `name` (default `jar`). Android keyboard preparation writes no recording. If Android retries inside `.run()`, the second file is `<test name>-retry.timeline.jsonl` in the same directory. If `thumbjar run` [restarts the entire command](#the-retry), the earlier files move to `out/attempt-1/`. Copy files you need before the next `thumbjar run` clears `out/`. Keep them private: workflows that upload `out/` also upload the recording.

Choose the exact call and attempt. For example, to read the first call of a test named `kyou` in project `android`:

```sh
file=out/android/kyou/1/kyou.timeline.jsonl
jq -c 'select(.kind == "boundary") | {step,live,model}' "$file"
tail -1 "$file"
```

For example, this sample shows 今日 in the field while `getText()` returned an empty string:

```json
{"step": 1, "live": "今日", "model": ""}
```

Each file covers one attempt. Every line has `version: 1`, the same `attempt` id and a `seq` number giving its order. Page rows have a connection `generation` and a monotonic page time `ms`. A `disconnect` ends a connection. A remount changes the generation. `baseline` is step 0. `start` and `boundary` bracket numbered steps. On an `event` row, `eventIndex` refers to the page event log, not the index in `Run.events`. For example, a throw in the second and last action can produce `{"kind":"failed","step":2,"phase":"action","skipped":0}` followed by `{"kind":"complete","step":2}` (other fields omitted). The driver saves each checkpoint before the next step and tries to retrieve buffered events before diagnostics without repeating the action or reading the model again.

Only a newline-terminated `complete` at the end of an intact file means recording finished, not that the call passed. Treat `incomplete`, a partial line or missing completion as a lost tail. Cancellation, an expired call deadline, navigation or a stalled connection can leave only the saved prefix, and `reason` says which. Each checkpoint is a separate read of the page, bounded by the transport's own limits and the call's deadline. A write failure warns separately and may leave no file.

The file is limited to 1,024 rows and 1,048,576 UTF-8 bytes including metadata and newlines. Page records use at most 1,022 rows and 1,047,552 bytes, reserving space for the ending. At capacity, `incomplete` reports `dropped` records counted through the checkpoint. Each sampled channel (including the event copy) is limited to 16,384 encoded JSON bytes and 32 levels below the root. These limits can't bound the time spent in your getters or reading the DOM.

### Run-level files (`out/`)

**Both platforms:**

- `verdict.json`: every test's outcome, reason, first diverging step, tap counts and artifact paths; see [verdict.json](#verdictjson).
- `calls.jsonl`: one JSON line per device call, written as the call settles, by whichever worker made it; see [the records](#the-records).
- `tests.jsonl`: one JSON line per test, written by the runner's adapter when a test file ends.
- `thumbjar-keys.json`: active keyboard map used by `.type(text)`.
- `thumbjar-session.json`: the device the run prepared, which every case types on; see [the device session](#the-device-session).
- `timing.txt` and `phases.log`: stage timestamps, device check verdicts and retry markers.
- `http.log`, `vitest.log`, `final.png`: page server log (the `--server` command's output with `--url`; none for `--url` alone), your command's output and post-command screenshot.
- `prepare.log`: preparation output (written in interactive terminals; printed to stdout off a terminal).
- `attempt-1/`: first attempt's files when `thumbjar run` retried on a fresh device.

**Android only:**

- `emulator.log`: emulator output when `run` booted the AVD.
- `logcat.txt`, `boot-logcat.txt`, `logcat-crash.txt`, `chrome-exit-info.txt`: device logs and Chrome exit info.
- `diagnose.txt`, `gboard-setup.log`, `ja-setup.log`, `ja-dictionary.log`, `en-warmup.log`, `en-warmup.jsonl`: preparation diagnostics.
- `ran-on.json`: what the device runs, read during preparation, which `run` copies into each `verdict.json` entry as `ranOn`.

**iOS only:**

- `sim.txt`: simulator UDID, iOS version, requested keyboards, `AppleKeyboards` after boot and whether they settled (`settled yes|no`).
- `appium.log`, `appium-stdio.log`: Appium server logs when `run` started Appium.
- `ios-key-map-events.json`: best-effort timeline written only if both iOS key-map keyboard waits time out. Version 1 keeps up to 500 host marks and page reports, with a count of page reports left out once it was full (`dropped`; the latest reports are the ones left out). `clockAnchor` is when the key-map walk started, `hostTime` marks a step or receipt of a report, and `pageTime` is the event time on the page, all in milliseconds since the Unix epoch. Reports can arrive late or not at all.
- `prep-failure.png`, `prep-processes.txt`, `prep-log.ndjson`, `prep-diagnostics.txt`: written only when the iOS simulator's preparation failed, before `run` shuts the simulator down; a page server that fails to start is reported in `http.log` instead — the screen, the simulator's `launchctl list`, and its own log for the preparation window filtered to `MobileSafari`, `com.apple.WebKit.WebContent` and `webinspectord`. All three are taken after the failure, so they describe the simulator the failure left rather than the attach itself, and they may help tell a Safari that never launched from one that never registered with the inspector rather than settle it. The captures start together and share a 60-second deadline. `prep-diagnostics.txt` records each outcome and elapsed time, plus the time to the log's first output or `no output`. If the log read stops early, any bytes already written remain in `prep-log.ndjson`. A failed capture never replaces the `PREP FAILED` reason.

### The device session

`thumbjar run` writes `out/thumbjar-session.json` once the device is ready to type and names it to the command it starts in `THUMBJAR_SESSION`. On iOS it includes the form checked against the simulator device type. Every case reads it for the device, the keyboard, the page, the key map and the out directory, so a case types on the device the command around it prepared and not on whatever the environment points at. A command started without `thumbjar run` has no session, and every chain fails saying so.

A command that runs several test workers has them take turns on the device, in the order they ask for it, so two of them never type at once. `thumbjar run` hands the turn out for as long as your command runs.

### The records

A run writes what happened as it happens, in two append-only files, and builds everything it reports from them.

- `calls.jsonl`: one line per `.run()` call, appended by the worker that made it the moment the call settles. Each holds the call's id, name, artifact directory, start and end, platform and keyboard, a one-word `outcome` (`passed`, `failed`, `unsupported` or `driver fault`) with a `note` saying why (a `.tapCaret()`, `.tap(at)`, `.doubleTap(at)`, `.longPress(at)` or `.tapPage(selector)` refused for a mistake in the case is `failed`, with the state `case-mistake`), and the driver's own state, taps and first diverging step. A case the keyboard cannot drive is an `unsupported` call: one the pre-device check stopped never touched the device and has no state, while one Gboard's search for a `type` character's key stopped is `skipped`, with the state and artifacts of the search it did on the device.
- `tests.jsonl`: one line per test, appended by the runner's adapter when a test file ends. Each line records the test's name, file, state, `test.fails`, duration, first error and the ids of its calls. A test that called `expectFailure`, `expectPageException` or `expectConversionRowGone` also has an `expectation`: its `kind` (`page-exception`, `conversion-row-gone` or `composition-split`), the `pattern` (`source` and `flags`, page exceptions only), the `callId` once the declared call settled, a `decision` (`matched`, `missing`, `rejected` or `not run`) and, unless matched or not run, a `diagnostic` saying why.

The driver's call states are `driving`, `complete`, `faulted`, `aborted`, `page-exception`, `conversion-row-gone`, `composition-split`, `case-mistake`, `inconclusive`, `device-offline` and `skipped`. On Android Gboard, [`conversion-row-gone`](vitest.md#expecting-the-conversion-row-to-disappear) records that the conversion row is no longer shown for an open reading. On Android Gboard `ja-JP`, [`composition-split`](vitest.md#expecting-a-failure) records a second `compositionstart` after a page step without a recorded `compositionend` for the open reading. Both calls end `failed` without a retry. These can be page failures, not proof of a cause. The iOS driver skips chains that leave a reading open across a page step; a missing candidate on a supported chain remains a fault.

Each line is one `write` through `O_APPEND`, so several worker processes append to one file without a lock and without losing each other's lines. A reader skips a line it cannot parse, as a killed worker can leave half of one; a complete record another worker appended behind such a fragment is still read, so one worker dying loses no other worker's call or test.

### verdict.json

Start here when inspecting a run. After your command exits, `thumbjar run` reads `calls.jsonl` and `tests.jsonl` and writes `out/verdict.json` (synchronised via `verdict.json.lock`), keyed by project and test file, with the platform recorded on each entry. A run under Vitest lists its tests. A command run under a runner thumbjar has no adapter for writes no `tests.jsonl`, and the verdict then lists one entry per device call, with an empty `project` and `file`, plus one named `the command the run started` when the command exited non-zero. Under `thumbjar run`, the records are the attempt's own: `run` clears `out/` before the first attempt, and the global setup leaves what it finds there, so a command that runs Vitest twice keeps every record.

Each entry records `project`, `platform` (`"android"` or `"ios"`), `file`, `name`, `outcome`, `reason` (for non-passing tests), `firstDivergingStep` (first step whose status was not `'done'`), `taps` (keys tapped and events recorded per step), `artifacts` (files written before the test file ended; on a timed-out test, files written during later cleanup still exist in `out/` even if absent from `artifacts`) and `ranOn`. A test that did not run has no `outcome`, unless its declaration was refused or unmet, it made a mistake in the case, or it caught an unaccepted page exception or composition failure. Those tests are `failed` even if skipped afterwards.

`ranOn` holds the versions the run's device had, read from the device after `run` prepared it and before your command started. Each field is a string. A field thumbjar could not read is absent, and so is a field the platform does not have (— below). An entry has no `ranOn` when nothing could be read. Each entry keeps the `ranOn` of the run that wrote it, so entries in one `verdict.json` can differ when their files last ran on different devices.

| Field           | Android                                                             | iOS                                                                                                   |
| --------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `os`            | `Android 16 (API 36)`                                               | `iOS 26.2`                                                                                            |
| `build`         | The build fingerprint                                               | The simulator runtime's build, `23C54`                                                                |
| `model`         | `sdk_gphone64_x86_64`                                               | Exact model, e.g. `iPhone 17` or `iPad Pro 11-inch (M4)`, not the form                                |
| `keyboard`      | Gboard's version                                                    | The simulator's keyboards, space-separated: `en_US@sw=QWERTY;hw=Automatic emoji@sw=Emoji`             |
| `browser`       | Chrome's version                                                    | —                                                                                                     |
| `imageTag`      | The system image tag of the `thumbjar` AVD, `google_apis_playstore` | —                                                                                                     |
| `imageRevision` | That system image's revision, `7`                                   | —                                                                                                     |
| `appium`        | —                                                                   | The Appium server's version                                                                           |
| `driver`        | —                                                                   | The XCUITest driver's version, only when `run` started the Appium that `thumbjar setup ios` installed |

The step summary has a `Ran on:` line under its table with these values, except the fingerprint and the iOS keyboards.

For `inconclusive`, `device offline` and `driver fault`, `reason` is the driver's own reason (or the thrown driver error / timeout abort reason), never a secondary error from the test body. For `failed`, `reason` is the page exception, `conversion-row-gone` or `composition-split` result, else the reason of a call that ended as a mistake in the case (also in a `test.fails` test, and when the test caught the rejection), else the first assertion error, or why a declaration was not met. A matched declaration gives an `expected failure` with the page exception, `conversion-row-gone` or `composition-split` result, as its `reason`. A split names the step, requested candidate, open reading, new update and UTF-16 offset.

An example from a 2.1.1 run of one file with a passed and an inconclusive test:

```json
{
  "version": 1,
  "thumbjar": "2.1.1",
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
      ],
      "ranOn": {
        "os": "Android 16 (API 36)",
        "build": "google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.D1/13818094:user/release-keys",
        "model": "sdk_gphone64_x86_64",
        "keyboard": "15.1.08.726012951-preload-x86_64",
        "browser": "133.0.6943.137",
        "imageTag": "google_apis_playstore",
        "imageRevision": "7"
      }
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
      ],
      "ranOn": {
        "os": "Android 16 (API 36)",
        "build": "google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.D1/13818094:user/release-keys",
        "model": "sdk_gphone64_x86_64",
        "keyboard": "15.1.08.726012951-preload-x86_64",
        "browser": "133.0.6943.137",
        "imageTag": "google_apis_playstore",
        "imageRevision": "7"
      }
    }
  ]
}
```
