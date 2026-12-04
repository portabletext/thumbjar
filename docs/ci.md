# CI on GitHub Actions

Device tests run on GitHub's `ubuntu-latest` runners with an x86_64 Android emulator. thumbjar's own [`.github/workflows/device.yml`](../.github/workflows/device.yml) is a working example. It runs `e2e/` and checks that thumbjar both passes a correct page and catches the planted input bug in `e2e/page/beforeinput.html`.

## The GitHub action

The `portabletext/thumbjar/android` action sets up the Android SDK with `thumbjar setup`, then runs one device test file with `thumbjar run`, which boots the emulator, and uploads the diagnostics. `thumbjar run` retries once on a fresh emulator when the first one fails as infrastructure. The action runs the `thumbjar` installed in `working-directory`, which must be 2.x.

![The Android action sets up the SDK with thumbjar setup, which installs the pinned emulator, and runs thumbjar run, which boots the emulator and runs the test file. If the run failed, thumbjar run reads timing.txt for the boot, the preparation and an adb check: when the device broke, it retries once on a fresh emulator; a test failing on a working device is not retried. The action then uploads what the run wrote to out/, verdict.json when the tests got that far, and fails the job if the tests failed. The job log has the full preparation output.](../assets/ci.svg)

Reference the action as `@v2`. The `v2` tag moves to every 2.x release, so it always matches the latest thumbjar 2.x on npm. Pin an exact release tag such as `@v2.0.0` if you want the action to match a locked thumbjar version.

```yaml
jobs:
  android:
    runs-on: ubuntu-latest
    timeout-minutes: 235
    strategy:
      fail-fast: false
      matrix:
        include:
          - {lang: ja, actionMinutes: 194}
          - {lang: en, actionMinutes: 214}
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - run: npm ci
      - run: npm run build

      - name: Run on emulator
        timeout-minutes: ${{ matrix.actionMinutes }}
        uses: portabletext/thumbjar/android@v2
        with:
          test: tests/${{ matrix.lang }}.test.ts
```

Run the action after checkout, Node setup, the install that brings in `thumbjar` and the build that writes the device project's page. Swap `npm ci` and `npm run build` for your package manager and page build. The action:

- enables KVM;
- fetches the uiautomator2 jar;
- restores the system image from the actions cache when a run on the default branch saved it;
- runs [`thumbjar setup`](host.md#thumbjar-setup), which installs platform-tools and the system image unless they are in place, installs the pinned emulator build after checking its archive's size and SHA-256, and creates the `thumbjar` AVD;
- checks the SDK's emulator is the pinned build;
- runs `thumbjar run` for `test`, which boots the `thumbjar` AVD without a window, runs the file, closes the emulator, and retries once on a fresh one when the first fails as infrastructure, see [the retry](#the-retry);
- checks the emulator is still the pinned build, and saves the system image to the cache after a passing run on the default branch or a schedule;
- uploads `out/` under the Vitest root as an artifact.

`thumbjar run` finds the device project in `config` that includes `test` and takes the keyboard and page from it, see [running.md](running.md#thumbjar-run). One action step runs one file. Run several files as a matrix, one job each.

### Inputs

| Input               | Default            |                                                                     |
| ------------------- | ------------------ | ------------------------------------------------------------------- |
| `test`              | required           | The device test file, relative to `working-directory`.              |
| `working-directory` | `.`                | The package that depends on `thumbjar` and holds the Vitest config. |
| `config`            | `vitest.config.ts` | The Vitest config, relative to `working-directory`.                 |
| `api-level`         | `36`               | The emulator's Android API level.                                   |

The artifact is named `thumbjar-android-<test>-api<api-level>-<run attempt>`, with each `/`, `\`, `"`, `:`, `<`, `>`, `|`, `*`, `?`, carriage return and line feed in `test` replaced by `-`. For `tests/ja.test.ts` on API 36 in the first attempt that is `thumbjar-android-tests-ja.test.ts-api36-1`. Two jobs that run the same file on the same API level in one workflow would upload the same name, which fails the second upload.

### The pinned emulator

The action installs emulator 37.2.12, build `16428233`, since emulator 37.2.13 crashes during guest process cleanup. The build is fixed per thumbjar release.

`thumbjar setup` installs the build the installed thumbjar pins. Unless the SDK already has that build, it streams the archive to a private file, unpacks it only once its size and SHA-256 match the pin, and swaps it in for `$ANDROID_HOME/emulator`, keeping the old emulator until the new one is in place. A mismatch fails the action and leaves the SDK as it was. Nothing else installs an emulator in the action after setup. The action checks the SDK's emulator is the pinned build before the run, failing before any boot when it is not, and again after the run. The check reads `Pkg.BuildId`, not the bytes.

The install assumes one writer per SDK. If the job is killed during the swap, `$ANDROID_HOME/emulator` can be missing, with the old emulator left at `$ANDROID_HOME/.thumbjar-emulator-*/previous`: move it back to `$ANDROID_HOME/emulator`, or delete that `.thumbjar-emulator-*` directory and rerun the job to install the pin afresh. The SDK cache holds only the system image, never the emulator.

### The retry

The retry is `thumbjar run`'s own, in the one run step, see [running.md](running.md#the-retry). When the first run fails, `thumbjar run` reads its `timing.txt` and runs once more on a freshly booted emulator only when one of these happened.

- The emulator never booted.
- adb lost the device after boot.
- Gboard's Japanese keyboard setup failed, or its dictionary never loaded, on a device that was still reachable.

A test failure on a reachable device is never retried, and a retry is never retried. The action fails when the run, its retry included, failed. `thumbjar run` empties `out/` before the first run only. Before the retry it moves the first run's files to `out/attempt-1/`, all but `timing.txt`, `phases.log` and `emulator.log`, which hold both runs, the first's lines above the retry's. The artifact, uploaded either way, so has the retry's files in `out/` and the first run's in `out/attempt-1/`.

### The step cap

thumbjar bounds every stage of the action itself but the SDK cache key lookup, and when one runs out of time the action fails naming the stage that hung, see [time budgets](#time-budgets). `timeout-minutes` on the step that uses the action is an optional backstop. If you set it, set it at or above two runs, the first and the retry, plus setup's bound, the jar fetch and the upload, so it never cuts the action off before thumbjar can say which stage hung. `runStepWorstSeconds(keyboard, testCount)` from `thumbjar/vitest` gives one run's figure: 71 minutes for `ja` with 4 tests and 81 for `en` with 5 in thumbjar's own workflow. So the example gives the step 194 and 214 minutes: two runs plus 4 for the jar, 42 for setup, 5 for the upload and 1 for the rest. See [time budgets](#time-budgets) for what one run and setup must cover.

## The manual job

To run without the action, set up the SDK and run `thumbjar run` yourself. `thumbjar run` boots the emulator, retries once on a fresh one as the action does, and closes it.

```yaml
jobs:
  android:
    runs-on: ubuntu-latest
    timeout-minutes: 235
    strategy:
      fail-fast: false
      matrix:
        include:
          - {lang: ja, runMinutes: 142}
          - {lang: en, runMinutes: 162}
    steps:
      - uses: actions/checkout@v7

      - name: Enable KVM group perms
        run: |
          echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
          sudo udevadm control --reload-rules
          sudo udevadm trigger --name-match=kvm

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - run: npm ci
      - run: npm run build

      - name: Set up the Android SDK
        timeout-minutes: 42
        run: |
          { yes || true; } | npx thumbjar setup

      - name: Run on emulator
        timeout-minutes: ${{ matrix.runMinutes }}
        run: npx thumbjar run tests/${{ matrix.lang }}.test.ts

      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: device-android-${{ matrix.lang }}-${{ github.run_attempt }}
          path: out/
```

The KVM step lets the runner's user open `/dev/kvm`, so the emulator runs with hardware acceleration. `yes` accepts the SDK licences `sdkmanager` asks about. Set `runMinutes` to two runs' cap, the first and the retry, as described below. This job has no SDK cache, so setup always downloads the system image, about 1.5 GB, with `sdkmanager`. The 42 minutes on the setup step are setup's bound, see [time budgets](#time-budgets): setup stops a call that runs out of time and fails naming it, so the step's cap is only a backstop.

`thumbjar setup` installs emulator 37.2.12, build `16428233`, since emulator 37.2.13 crashes during guest process cleanup, and creates the `thumbjar` AVD. The hosted runner sets no `DISPLAY`, so `thumbjar run` boots it with `-no-window -gpu swiftshader_indirect`, see [running.md](running.md#the-device).

The `google_apis_playstore` image comes with Chrome and Gboard. `thumbjar run` finds the file's device project, serves its page, prepares the device and runs the file. The driver downloads the uiautomator2 jar on first use. Each file in its own job needs one device project per keyboard, see [vitest.md](vitest.md).

The job summary gets a table of each file's tests, since the setup file writes to `$GITHUB_STEP_SUMMARY`. See [vitest.md](vitest.md).

## Time budgets

Every stage of thumbjar has a time bound, a process it stops when it runs out of time with every process it started. Set your step timeouts at or above these bounds, so the CI system never cuts a step off before thumbjar can report why it ended. They are caps, not expected durations.

- One `runOnDevice` call takes at most 636 seconds. The device project's test timeout is 661 seconds. Time spent waiting for earlier calls counts against it.
- Preparing the device takes at most 889 seconds for `ja` and 822 for `en`.
- The action's fetch of the uiautomator2 jar before boot takes at most 165 seconds.
- `thumbjar run` finds the file's device project in the Vitest config in at most 67 seconds: 60, 5 to stop and 2 of kill grace.
- `thumbjar setup` takes at most 2481 seconds, 42 minutes, with each call's 5 seconds to stop and 2 of kill grace: 37 for `java -version` (30 to answer), 1807 for the `sdkmanager` install of platform-tools and the system image (1800, which covers a cold cache's 1.5 GB download and reading the licences it asks about), 510 for the pinned emulator's install (three downloads of 120 seconds, 15 apart, and an unpack of 120), and 127 for `avdmanager create avd` (120). When `sdkmanager` or `avdmanager` runs out of time, setup stops it and fails naming the call and its bound. Checking the tools and the unpacked build, the emulator's swap and writing the AVD's config have no bound of their own, and only take seconds.
- `thumbjar run` waits up to 360 seconds for the emulator it booted to come online, finish booting and take the settings it gives it after boot.

These bounds assume adb processes exit after SIGKILL. When one does not, no later typing starts.

`thumbjar/vitest` exports the bounds for your own budgeting.

- `runStepWorstSeconds(keyboard, testCount)` is the longest one run of `thumbjar run` takes when it boots the emulator, the boot wait and the close of the emulator included. A retry is a second run.
- `countDeviceTests(source)` counts the tests in a test file's source.

`thumbjar run` counts the file's tests with `countDeviceTests` to cap the test stage. `countDeviceTests` counts `test(` and `test.fails(` calls at the start of a line. When that does not match what Vitest collects, for example with `test.for` or tests generated in a loop, declare the total, skipped tests included, and keep a collection test that checks the declaration against the count Vitest collects.

```ts
// thumbjar-test-count: 13
```

One run must cover the boot of the emulator, the read of the project's page URL, preparation, the test file, the final diagnostics and the close of the emulator. In thumbjar's own workflow that is 71 minutes for `ja` with 4 tests and 81 for `en` with 5, and a step that may retry gets twice that, as `runMinutes` does above. Each added test adds up to 661 seconds to each run, so raise them when you add tests.

## Failures and flakes

Assertions never retry, and the device project sets `retry: 0`. The driver retries some faults on its own. See [cases.md](cases.md#retries).

Known sources of flakes are slow emulator boots, dropped Chrome DevTools connections and partial Gboard accessibility dumps. Keep them apart from assertions about your page's text and state.

When a job fails, download the artifact and start with `phases.log` and `timing.txt`. See [running.md](running.md#artifacts) for every file.
