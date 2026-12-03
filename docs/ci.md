# CI on GitHub Actions

Device tests run on GitHub's `ubuntu-latest` runners with an x86_64 Android emulator. thumbjar's own [`.github/workflows/device.yml`](../.github/workflows/device.yml) is a working example. It runs `e2e/` and checks that thumbjar both passes a correct page and catches the planted input bug in `e2e/page/beforeinput.html`.

## The GitHub action

The `portabletext/thumbjar/android` action boots the emulator, runs one device test file on it and uploads the diagnostics. It retries once on a fresh emulator when the first one fails as infrastructure. It runs the `thumbjar` installed in `working-directory`, which must be 2.x.

![The Android action boots a pinned emulator and runs the test file as thumbjar run does. If the run failed, it reads timing.txt for the boot, the preparation and an adb check: when the device broke, it retries once on a fresh emulator; a test failing on a working device is not retried. It then uploads what the run wrote to out/, verdict.json when the tests got that far, and fails the job if the tests failed. The job log has the full preparation output.](../assets/ci.svg)

Reference the action as `@v2`. The `v2` tag moves to every 2.x release, so it always matches the latest thumbjar 2.x on npm. Pin an exact release tag such as `@v2.0.0` if you want the action to match a locked thumbjar version.

```yaml
jobs:
  android:
    runs-on: ubuntu-latest
    timeout-minutes: 186
    strategy:
      fail-fast: false
      matrix:
        include:
          - {lang: ja, actionMinutes: 165}
          - {lang: en, actionMinutes: 141}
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
- installs the pinned emulator build after checking its archive's size and SHA-256;
- caches the system image;
- boots a fresh emulator and runs `thumbjar run` for `test` inside [`reactivecircus/android-emulator-runner`](https://github.com/ReactiveCircus/android-emulator-runner), with the same emulator settings as [the manual job](#the-manual-job);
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

Before the emulator runner starts, the action streams the archive to a private file, unpacks it only once its size and SHA-256 match the pin, and swaps it in for `$ANDROID_HOME/emulator`, keeping the old emulator until the new one is in place. A mismatch fails the action and leaves the SDK as it was. This verifies the archive before it is installed, not what the runner launches: the runner's own `sdkmanager --install emulator` still runs before launch, and on hosted runners it installs into `emulator-2` (run 46129686772), after which the runner launches whatever is in `emulator/`. The runner has no hook that can stop the launch, so the action checks the emulator's build after boot and before any test, failing the run when it is not the pinned build, and again after the runs. The check reads `Pkg.BuildId`, not the bytes.

The install assumes one writer per SDK. If the job is killed during the swap, `$ANDROID_HOME/emulator` can be missing, with the old emulator left at `$ANDROID_HOME/.thumbjar-emulator-*/previous`: move it back to `$ANDROID_HOME/emulator`, or delete that `.thumbjar-emulator-*` directory and rerun the job to install the pin afresh. The SDK cache holds only the system image, never the emulator.

### The retry

When the first run fails, the action reads its `timing.txt` and runs once more on a fresh emulator only when one of these happened.

- The emulator never booted.
- adb lost the device after boot.
- Gboard's Japanese keyboard setup failed, or its dictionary never loaded, on a device that was still reachable.

A test failure on a reachable device is never retried, and a retry is never retried. The action fails when its last run failed. Both runs write to the same `out/`, which neither empties, unlike `thumbjar run`, so the artifact holds both runs' evidence and is uploaded either way.

### The step cap

Composite actions take no `timeout-minutes` of their own, so set it on the step that uses the action. It must cover two runs, the first and the retry, plus the jar fetch, the emulator install and the upload. thumbjar's own workflow budgets 73 minutes per run for `ja` with 4 tests and 61 for `en` with 3, so the step gets 165 and 141 minutes: two runs plus 4 for the jar, 9 for the emulator install, 5 for the upload and 1 for the rest. `runStepWorstSeconds(keyboard, testCount)` from `thumbjar/vitest` gives one run's figure. See [time budgets](#time-budgets) for what one run must cover.

## The manual job

To run the emulator yourself, without the action's retry, use the emulator runner directly.

```yaml
jobs:
  android:
    runs-on: ubuntu-latest
    timeout-minutes: 101
    strategy:
      fail-fast: false
      matrix:
        include:
          - {lang: ja, runMinutes: 73}
          - {lang: en, runMinutes: 61}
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

      - name: Run on emulator
        timeout-minutes: ${{ matrix.runMinutes }}
        uses: reactivecircus/android-emulator-runner@v2
        with:
          api-level: 36
          target: google_apis_playstore
          arch: x86_64
          emulator-build: 16428233
          profile: pixel_6
          disable-animations: true
          ram-size: 4096M
          cores: 4
          heap-size: 512M
          avd-name: thumbjar
          emulator-options: -no-window -gpu swiftshader_indirect -noaudio -no-boot-anim
          emulator-boot-timeout: 360
          script: npx thumbjar run tests/${{ matrix.lang }}.test.ts

      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: device-android-${{ matrix.lang }}-${{ github.run_attempt }}
          path: out/
```

The KVM step lets the runner's user open `/dev/kvm`, so the emulator runs with hardware acceleration. Set `runMinutes` to one run's cap, as described below.

`avd-name: thumbjar` names the runner's emulator so `thumbjar run` uses it instead of booting its own; setting `ANDROID_SERIAL` does the same. `emulator-build: 16428233` pins emulator 37.2.12. Emulator 37.2.13 crashes during guest process cleanup.

The `google_apis_playstore` image comes with Chrome and Gboard. `thumbjar run` finds the file's device project, serves its page, prepares the device and runs the file inside the runner's `script`, so the emulator stays up for all of it. The driver downloads the uiautomator2 jar on first use. Each file in its own job needs one device project per keyboard, see [vitest.md](vitest.md).

The job summary gets a table of each file's tests, since the setup file writes to `$GITHUB_STEP_SUMMARY`. See [vitest.md](vitest.md).

## Time budgets

Every stage of thumbjar has a time bound. Set your step timeouts at or above these bounds, so the CI system never cuts a step off before thumbjar can report why it ended. They are caps, not expected durations.

- One `runOnDevice` call takes at most 636 seconds. The device project's test timeout is 661 seconds. Time spent waiting for earlier calls counts against it.
- Preparing the device takes at most 889 seconds for `ja` and 822 for `en`.
- The action's fetch of the uiautomator2 jar before boot takes at most 165 seconds.
- `thumbjar run` finds the file's device project in the Vitest config in at most 67 seconds: 60, 5 to stop and 2 of kill grace.
- The pinned emulator's install has 510 seconds of timed stages: three downloads of 120 seconds, 15 apart, and an unpack of 120. Checking the unpacked build and the swap have no bound of their own, and only take seconds.
- The emulator runner waits up to 360 seconds for boot with `emulator-boot-timeout: 360`.

These bounds assume adb processes exit after SIGKILL. When one does not, no later typing starts.

`thumbjar/vitest` exports the bounds for your own budgeting.

- `runStepWorstSeconds(keyboard, testCount)` is the longest one `thumbjar run` inside the emulator runner takes, the runner setup and boot wait included.
- `countDeviceTests(source)` counts the tests in a test file's source.

`thumbjar run` counts the file's tests with `countDeviceTests` to cap the test stage. `countDeviceTests` counts `test(` and `test.fails(` calls at the start of a line. When that does not match what Vitest collects, for example with `test.for` or tests generated in a loop, declare the total, skipped tests included, and keep a collection test that checks the declaration against the count Vitest collects.

```ts
// thumbjar-test-count: 13
```

Each `runMinutes` must cover the runner setup, the boot wait, the read of the project's page URL, preparation, the test file and the final diagnostics. In thumbjar's own workflow that is 71 minutes for `ja` with 4 tests and 59 for `en` with 3. Each added test adds up to 661 seconds, so raise them when you add tests.

## Failures and flakes

Assertions never retry, and the device project sets `retry: 0`. The driver retries some faults on its own. See [cases.md](cases.md#retries).

Known sources of flakes are slow emulator boots, dropped Chrome DevTools connections and partial Gboard accessibility dumps. Keep them apart from assertions about your page's text and state.

When a job fails, download the artifact and start with `phases.log` and `timing.txt`. See [running.md](running.md#artifacts) for every file.
