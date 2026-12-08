# Running tests

The `thumbjar` command prepares a device and runs device tests on it: the Android emulator, or the iOS Simulator for a project with `device: 'ios'`. `thumbjar run` picks or boots the device the project's platform calls for, see [the device](#the-device). In CI, run `thumbjar setup android --with-kvm` and `thumbjar run` as plain steps, see [ci.md](ci.md#the-steps); there is no iOS workflow.

`thumbjar setup <android|ios>` (see [host.md](host.md#thumbjar-setup-android) and [ios.md](ios.md#thumbjar-setup-ios)), `thumbjar run` and `thumbjar serve` are the commands for you. `thumbjar run` calls the others internally, and they may change in any release.

## thumbjar run

```sh
npx thumbjar run tests/ja-JP.test.ts
npx thumbjar run tests/ja-JP.test.ts --config vitest.android.config.ts --port 9000
```

Finds the device project that includes the file, serves its page, prepares the device for its keyboard, runs the file and collects diagnostics. It is the usual way to run device tests.

![thumbjar run in seven stages: pick the device project from the Vitest config, empty out/, boot the thumbjar emulator unless it is already running or ANDROID_SERIAL picks a device, serve the page, prepare Chrome, Gboard and the keyboard, run the file with Vitest, then collect diagnostics and close the emulator it booted.](../assets/run.svg)

- `<file>` is the test file to run, relative to the working directory.
- `--config` is the Vitest config file. It defaults to `vitest.config.ts`.
- `--port` is the port to serve the page on. It defaults to `8765`. `run` uses it in the page URL, on Android forwards that port on the device to your machine with `adb reverse`, so Chrome on the device reaches the page at `localhost`, and sets `THUMBJAR_PAGE_PORT` for the tests. When you run Vitest yourself with `thumbjar serve --port N`, set `THUMBJAR_PAGE_PORT=N` so the tests reach the right URL.

`run` first loads the config the way `vitest run` does (`VITEST` and `TEST` set to `true`, and `NODE_ENV` to `test` unless set). It takes the projects made with `jarProject` whose test files, after their `include` and `exclude`, contain the file. Exactly one must match. In that project it collects the file's tests, importing the file as `vitest run` does but without running global setup, hooks or tests, and closes Vitest again. Collecting runs the project's setup files, the file's top-level code and the modules it imports before `run` prepares the device or serves the page, so put work that needs the device or the page in hooks such as `beforeAll`. The test stage gets 661 seconds for each test it collected on Android, and 1500 on iOS, each platform's own test timeout. It fails before it boots or prepares the device when no project matches, when more than one does, when the project's page does not exist, when Vitest cannot import the file or collects no test from it, or when all of this takes more than 60 seconds.

The whole `run`, the retry included, stops after 195 minutes. It then stops the stage it is in, logs `RUN TIMED OUT`, closes the device it booted and exits with `1`.

The project's `page` is resolved against the Vitest root, the config's `root` or the working directory, even for a project with a `root` of its own. `run` serves the page's directory and opens the page by its file name. Everything `run` and the tests write goes to `out/` under the same root, which `run` empties before it writes anything, so `out/` holds that run's files only. An `out/` that is a symlink it leaves as it is, naming that in a phase line, rather than delete through the link.

`run` uses the Vitest installed in the working directory's package and runs exactly the file you give, in that project, as `vitest run --config <config> --project <project>` would.

If preparation fails, `run` exits with `1`. Otherwise it exits with the test stage's status, or `1` when it booted the device and could not close it. After a retry, see [the retry](#the-retry), it exits with the retry's status.

### What you see

In a terminal, `run` prints a line for each stage you wait on, the device it chose, the preparation and the test file, and then Vitest's own report. Preparation's output goes to `prepare.log` in `out/` instead of the terminal, and the `PHASE` lines go to `phases.log`. Only the `PHASE` lines that say a stage went as it should are kept back: every other one is printed, so no failure is lost. A failed preparation prints its reason and then everything it had written to `prepare.log`, and a run that fails ends by naming the `out/` directory holding the rest. Off a terminal, in CI and through a pipe, `run` prints every line, preparation's output included.

### The device

#### Android

`run` picks the device in this order:

1. `ANDROID_SERIAL`, when set. `adb devices` must list it as `device`, or `run` fails before any device work.
2. A running emulator of the `thumbjar` AVD. With more than one, the first `adb devices` lists, and `run` says so.
3. Otherwise `run` boots the `thumbjar` AVD with `-no-snapshot -noaudio -no-boot-anim` and `-port` set to the first console port from 5554 that `adb devices` does not list. It adds `-gpu swiftshader_indirect` on Apple Silicon, and `-no-window -gpu swiftshader_indirect` on Linux when `DISPLAY` is not set, as on GitHub's hosted runners; otherwise the emulator opens a window. It waits up to 360 seconds for the emulator to come online, finish booting, wake the screen and turn off animations. It gives the emulator the directory `thumbjar setup android` created the AVD in as `ANDROID_AVD_HOME`: `ANDROID_AVD_HOME` itself, else `avd` in `ANDROID_USER_HOME`, else `~/.android/avd`. It appends its output to `emulator.log` in `out/`, and fails naming what is missing when `emulator` is in neither the Android SDK nor `PATH`, that directory does not exist, which would lead the emulator to look elsewhere, or the AVD is not in it. The 360 seconds cover all of it; a run that runs out of them says whether Android never finished booting or which command after boot had not returned.

`run` uses the `adb` and `emulator` of the Android SDK at `ANDROID_HOME`, else `ANDROID_SDK_ROOT`, else `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux, and those on `PATH` only when the SDK has none. Every stage of the run, the preparation and the tests included, uses the same `adb`. Without `adb` in either place, `run` fails before any device work.

`run` ignores every other device, and never closes a device it did not boot. It closes an emulator it booted when the run ends, whether the tests pass or fail, preparation fails, or you press Ctrl-C or send SIGTERM. If the emulator is still running after it tried to close it, `run` says so and exits with `1`.

`BOOTED` in `timing.txt` and the 360-second wait for the Japanese dictionary count from when the emulator `run` booted came online, or from the start of the run on a device that was already running.

#### iOS

`run` picks the simulator `THUMBJAR_IOS_UDID` names, booted or not, else one named `thumbjar`, from `xcrun simctl list devices -j`. With several of that name it takes the newest runtime's and says so. Without either it fails before any device work, naming `thumbjar setup ios`.

A booted simulator whose preferences already hold the project's keyboards is used as it is. Any other is shut down, given the keyboards and booted: the preferences daemon writes its own copy over the plists at shutdown, so a write made while the simulator runs would be undone. It waits up to 900 seconds for `simctl boot` and `simctl bootstatus -b`.

`run` then turns the hardware keyboard off for that simulator, opens the Simulator.app of the Xcode `xcode-select -p` names on it, and leaves an Appium listening on port 4723: the one already answering there, else the one `thumbjar setup ios` installed under `~/.thumbjar/appium`, started with its log in `out/appium.log`. It installs nothing: with neither a server nor an install it says so and fails.

It shuts down only a simulator it booted itself, and stops only an Appium it started. A simulator it found booted with the project's keyboards and an Appium that was already answering are left running.

### The retry

When `run` booted the device itself and closed it, and the run failed as infrastructure, `run` runs once more on a freshly booted device. It decides from `timing.txt`, logs a line saying why, appends `RETRY` to `timing.txt` and boots again.

On Android:

- The emulator never finished booting (`BOOT_RETRY`).
- adb lost the device after boot (`DEVICE_LOST_RETRY`).
- Gboard keyboard setup failed, or its Japanese dictionary never loaded, on a device that was still reachable (`GBOARD_SETUP_RETRY`, `DICTIONARY_RETRY`).

On iOS:

- The simulator never booted (`BOOT_RETRY`).
- simctl no longer listed it as booted (`DEVICE_LOST_RETRY`).
- No Safari session opened for any test on a simulator that was still reachable (`NO_SESSION_RETRY`), which is a WebDriverAgent or Safari attach that failed before any step ran.

`out/` is not emptied for the retry: `timing.txt`, `phases.log` and `emulator.log` stay and hold both runs, the retry's after the first's, and every other file and directory the first run wrote moves to `out/attempt-1/` first, so the retry's `http.log`, `prepare.log`, `appium.log`, `boot-logcat.txt`, `logcat.txt`, final captures, verdict and driver files overwrite none of the first run's. A file that cannot be moved stays in `out/`, and `phases.log` names it.

`run` never retries a test failure on a reachable device, a run on a device it did not boot, from `ANDROID_SERIAL`, a running emulator or a simulator it found booted and ready, a run it could not close the device of, or a run you stopped, and never retries a retry. This is the same in CI and on your machine.

### Preparation

#### Android

Preparation first waits for the device to finish booting, until `getprop sys.boot_completed` prints `1`, and fails after 360 seconds without it. Nothing else touches the device before then. It then attempts to disable Play Store updates, waits out system error dialogs after boot, sets up Chrome and the soft keyboard and checks that the page answers.

Preparation leaves the Android emulator on the project’s Gboard language and layout. Each run checks that selection before it types. If you omit `layout`, preparation uses Gboard’s default for that language. For `ja-JP`, it selects romaji QWERTY and keeps the default `en-US` layout for the dictionary check.

For `ja-JP`, preparation also waits for this boot's dictionary load, at most 360 seconds after the emulator came online. On a `thumbjar` emulator that `run` found running with the layout already added by an earlier run, the device log may no longer hold that load, so preparation force-stops Gboard, selects it again as the input method, raises it in Japanese on the page, and waits for the load Gboard logs after the restart instead. Either way it then switches Gboard to Japanese and checks that typing `kyou` offers conversion candidates, and that Gboard rebuilt its Japanese session on the loaded dictionary, after the switch or, after a restart, after the restarted Gboard's load.

When Gboard logs `Failed to load data [Status::MMAP_FAILURE(4)]` for its dictionary file, the file it downloaded is broken and Gboard fails on it on every boot. When no load follows within 20 seconds, preparation fails then, without waiting out the 360 seconds. Clear Gboard's data with `adb shell pm clear com.google.android.inputmethod.latin` and run again, so preparation adds the Japanese layout again and Gboard downloads the dictionary afresh.

For `en-US` with the default layout, it types `hello` and Space into the page so Chrome and Gboard are past their first use. The page URL gets `thumbjar=english-warmup` added, so your page can tell. A page that saves its input will save `Hello`. It tries up to three times and fails if no attempt gives `Hello`, ignoring case. Each attempt is a line in `en-warmup.jsonl` and, on GitHub Actions, in the step summary.

#### iOS

The keyboards go in before the boot, see [the device](#the-device), so preparation after it only writes `sim.txt`, turns the hardware keyboard off, opens the Simulator.app and leaves an Appium listening. The tests themselves drive Safari through that server.

## thumbjar serve

```sh
npx thumbjar serve dist --port 8765
```

Serves a directory over HTTP and logs one line per request. `--port` defaults to `8765`. Use it when you run Vitest yourself on a device `thumbjar run` prepared earlier, or on the iOS Simulator.

## Artifacts

Each `jar(context).run()` writes to a directory of its own under `{project root}/out`: `<project>/<test name>/<n>/`, where `<project>` is the Vitest project's name, `<test name>` is the test name in lowercase with dashes, and `<n>` counts the runs from 1. A leading `Scenario: ` is dropped. The files in it start with the test name, such as `ja-JP/kyou-converts-to/1/kyou-converts-to.json`, so two projects, two tests of the same name, or two runs in one test never write to the same file. Retry artifacts add `-retry`.

Only `thumbjar run` empties `out/`, at the start of the run. A plain `vitest run` keeps the directories an earlier run left and numbers its own calls after them. `verdict.json` lists the files of this run.

- `<test name>.json` holds the options, step records and result.
- `<test name>-keyboard.xml` and a screenshot capture the keyboard after loading.
- `<test name>-fail.xml` and a screenshot capture the screen after a failed attempt.

- `verdict.json` is the run's verdict, one file for every test file. See [below](#verdictjson).

`thumbjar run` also writes these to `out/` under the Vitest root, on both platforms.

- `timing.txt` and `phases.log` time each stage.
- `http.log` logs the page server's requests.
- `vitest.log` holds the test output.
- `final.png` is a screenshot taken after the test stage.
- `prepare.log` holds preparation's own output, written only in a terminal, where it does not go to the screen.

On Android it adds these.

- `logcat.txt` holds the device log from the start of the test stage, and `logcat-crash.txt` and `chrome-exit-info.txt` are collected after it.
- `diagnose.txt` is written by preparation. Japanese preparation adds `ja-setup.log` and `ja-dictionary.log`. The default US English warm-up adds `en-warmup.log` and `en-warmup.jsonl`. Other Gboard setup, including US English with an explicit layout, writes `gboard-setup.log`.
- `emulator.log` holds the emulator's own output, for an emulator `run` booted.

On iOS it adds these.

- `sim.txt` names the simulator, its iOS version and the keyboards it came up with.
- `appium.log` and `appium-stdio.log` hold the server's log, for an Appium `run` started.

After failed preparation or failed tests, `run` checks the device and records the result in `timing.txt`.

### verdict.json

Start here after downloading the artifact. thumbjar's setup file writes `verdict.json` to `{project root}/out` after each test file and merges every test file of the run into it. Each entry names the Vitest project and the platform, so two device projects keep their entries apart. A test file that runs again in the same project replaces its entries. Entries of test files that no longer exist under the project's root are dropped. Each project prunes only its own entries. Global setup removes the verdict an earlier run left. `counts` counts the entries of `tests` by outcome. Writers take turns through `verdict.json.lock` beside it.

Each test has the outcome the job summary counts it by and, for a test that did not pass, the `reason`. For `inconclusive`, `device offline` and `driver fault` it is the driver's own reason, or else the message of the error the test's last driver call threw. For a test that timed out before that call settled, that message is the test's timeout. It is never the test's own error, which can be an unrelated assertion after the test caught the call's error. For `failed` it is the page's exception or else the assertion's message. The entry also holds the first step of the last attempt that did not end `done`, the keys and events counted per step, and the files every driver call of the test wrote in this run.

`artifacts` is read once the test file's tests have ended. A test cut off by its timeout lists only the files written before then. Files the driver's cleanup writes after that are missing, such as the iOS page source, screenshot and step JSON, though they are still in the run's directory. A test that did not run has no `outcome`.

```json
{
  "version": 1,
  "thumbjar": "1.2.0",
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
      "project": "device",
      "platform": "android",
      "file": "tests/enter.test.ts",
      "name": "Scenario: Typing foo",
      "outcome": "passed",
      "taps": [{"keys": 3, "events": 3}],
      "artifacts": [
        "device/typing-foo/1/typing-foo-keyboard.xml",
        "device/typing-foo/1/typing-foo.json"
      ]
    },
    {
      "project": "device",
      "platform": "android",
      "file": "tests/enter.test.ts",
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
        "device/enter-after-foo/1/enter-after-foo-fail.xml",
        "device/enter-after-foo/1/enter-after-foo-keyboard.xml",
        "device/enter-after-foo/1/enter-after-foo.json"
      ]
    }
  ]
}
```
