# CI on GitHub Actions

Device tests run on GitHub's `ubuntu-latest` runners with an x86_64 Android emulator. thumbjar's own [`.github/workflows/device.yml`](../.github/workflows/device.yml) is a working example. It runs `e2e/` and checks that thumbjar both passes a correct page and catches the planted input bug in `e2e/page/beforeinput.html`.

## The steps

Run thumbjar as plain workflow steps: `thumbjar setup --with-kvm` prepares the runner, `thumbjar run` runs one device test file, and `actions/upload-artifact` uploads what the run wrote. There is no thumbjar action. The steps run the `thumbjar` your lockfile installs, so the workflow and the package never disagree on a version.

![thumbjar setup installs the pinned emulator, then thumbjar run boots the emulator and runs the test file. If the run failed, thumbjar run reads timing.txt for the boot, the preparation and an adb check: when the device broke, it retries once on a fresh emulator; a test failing on a working device is not retried. The upload step then uploads what the run wrote to out/, verdict.json when the tests got that far, and the job fails if the tests failed. The job log has the full preparation output.](../assets/ci.svg)

```yaml
jobs:
  android:
    runs-on: ubuntu-latest
    timeout-minutes: 234
    strategy:
      fail-fast: false
      matrix:
        include:
          - {lang: ja, runMinutes: 142}
          - {lang: en, runMinutes: 162}
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - run: npm ci
      - run: npm run build

      - run: npx thumbjar setup --with-kvm
        timeout-minutes: 46

      - run: npx thumbjar run tests/${{ matrix.lang }}.test.ts
        timeout-minutes: ${{ matrix.runMinutes }}

      - if: always()
        uses: actions/upload-artifact@v7
        with:
          name: thumbjar-android-${{ matrix.lang }}-${{ github.run_attempt }}
          path: out/
```

Run setup after checkout, Node setup, the install that brings in `thumbjar` and the build that writes the device project's page. Swap `npm ci` and `npm run build` for your package manager and page build. When the package is in a subdirectory, give the setup and run steps its `working-directory` and upload `<directory>/out/`. `out/` is under the Vitest root, so a config that sets `root` moves it.

[`thumbjar setup --with-kvm`](host.md#thumbjar-setup):

- lets the runner's user open `/dev/kvm`, see [KVM](#kvm);
- installs platform-tools and the system image unless they are in place, about 1.5 GB on a fresh runner;
- installs the pinned emulator build after checking its archive's size and SHA-256, see [the pinned emulator](#the-pinned-emulator);
- creates the `thumbjar` AVD;
- fetches the uiautomator2 server jar into the package's cache.

`thumbjar run` finds the device project in the Vitest config that includes the file and takes the keyboard and page from it, see [running.md](running.md#thumbjar-run). It boots the `thumbjar` AVD with `-no-window -gpu swiftshader_indirect`, since the hosted runner sets no `DISPLAY`, runs the file, closes the emulator, and retries once on a fresh one when the first fails as infrastructure, see [the retry](#the-retry). One run step runs one file. Run several files as a matrix, one job each, and give each artifact its own name: two uploads of the same name in one workflow run fail the second.

The `google_apis_playstore` image comes with Chrome and Gboard. The job summary gets a table of each file's tests, since the setup file writes to `$GITHUB_STEP_SUMMARY`, see [vitest.md](vitest.md).

On a fresh `ubuntu-latest` runner, setup took 58 seconds, 49 of them downloading the system image, so there is nothing to cache.

### KVM

The emulator needs to open `/dev/kvm`. GitHub's hosted Ubuntu runners have it as `root:kvm` with mode `0660`, and the runner's user is not in the `kvm` group. With `--with-kvm`, when this user cannot read and write `/dev/kvm`, setup installs the udev rule GitHub documents for these runners with non-interactive `sudo -n`, which hosted runners allow without a password, and checks again:

```sh
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo -n tee /etc/udev/rules.d/99-kvm4all.rules
sudo -n udevadm control --reload-rules
sudo -n udevadm trigger --name-match=kvm
```

The rule lets every user on the machine open `/dev/kvm`. Setup prints the commands before it runs them. When sudo asks for a password, is missing, or `/dev/kvm` is still not usable afterwards, setup fails with the commands to run yourself. Without `--with-kvm`, setup changes nothing on the host and fails on an unusable `/dev/kvm` with the same commands. On a self-hosted runner, prefer adding the runner's user to the `kvm` group once and leaving `--with-kvm` out.

### The pinned emulator

`thumbjar setup` installs emulator 37.2.12, build `16428233`, since emulator 37.2.13 crashes during guest process cleanup. The build is fixed per thumbjar release.

Unless the SDK already has that build, setup streams the archive to a private file, unpacks it only once its size and SHA-256 match the pin, and swaps it in for `$ANDROID_HOME/emulator`, keeping the old emulator until the new one is in place. A mismatch fails setup and leaves the SDK as it was. After the install, setup checks the SDK's emulator names the pinned build in its `source.properties`, which reads `Pkg.BuildId`, not the bytes. Nothing else in the steps installs an emulator.

The install assumes one writer per SDK. If the job is killed during the swap, `$ANDROID_HOME/emulator` can be missing, with the old emulator left at `$ANDROID_HOME/.thumbjar-emulator-*/previous`: move it back to `$ANDROID_HOME/emulator`, or delete that `.thumbjar-emulator-*` directory and rerun the job to install the pin afresh.

### The retry

The retry is `thumbjar run`'s own, in the one run step, see [running.md](running.md#the-retry). When the first run fails, `thumbjar run` reads its `timing.txt` and runs once more on a freshly booted emulator only when one of these happened.

- The emulator never booted.
- adb lost the device after boot.
- Gboard's Japanese keyboard setup failed, or its dictionary never loaded, on a device that was still reachable.

A test failure on a reachable device is never retried, and a retry is never retried. The run step fails when the run, its retry included, failed, and the upload runs anyway with `if: always()`. `thumbjar run` empties `out/` before the first run only. Before the retry it moves the first run's files to `out/attempt-1/`, all but `timing.txt`, `phases.log` and `emulator.log`, which hold both runs, the first's lines above the retry's. The artifact so has the retry's files in `out/` and the first run's in `out/attempt-1/`.

### The step caps

thumbjar bounds every stage itself, and when one runs out of time it fails naming the stage that hung, see [time budgets](#time-budgets). `timeout-minutes` on the steps is an optional backstop. If you set it, set it at or above thumbjar's own bounds, so it never cuts a step off before thumbjar can say which stage hung.

- The setup step: 46 minutes, setup's bound.
- The run step: two runs, the first and the retry. `runStepWorstSeconds(keyboard, testCount)` from `thumbjar/vitest` gives one run's figure: 71 minutes for `ja` with 4 tests and 81 for `en` with 5 in thumbjar's own workflow, so 142 and 162 minutes.
- The job: the steps' caps plus room for checkout, Node, the install and the build.

## Time budgets

Every stage of thumbjar has a time bound, a process it stops when it runs out of time with every process it started. Set your step timeouts at or above these bounds, so the CI system never cuts a step off before thumbjar can report why it ended. They are caps, not expected durations.

- One `runOnDevice` call takes at most 636 seconds. The device project's test timeout is 661 seconds. Time spent waiting for earlier calls counts against it.
- Preparing the device takes at most 889 seconds for `ja` and 822 for `en`.
- `thumbjar run` finds the file's device project in the Vitest config in at most 67 seconds: 60, 5 to stop and 2 of kill grace.
- `thumbjar setup --with-kvm` takes at most 2732 seconds, 46 minutes, with each call's 5 seconds to stop and 2 of kill grace: 37 for `java -version` (30 to answer), 86 for the KVM rule (three `sudo -n` calls of 20 and 5 for udev to apply it), 1807 for the `sdkmanager` install of platform-tools and the system image (1800, which covers a 1.5 GB download and reading the licences it asks about), 510 for the pinned emulator's install (three downloads of 120 seconds, 15 apart, and an unpack of 120), 127 for `avdmanager create avd` (120), and 165 for the uiautomator2 jar (three downloads of 45 seconds, 15 apart). When `sdkmanager` or `avdmanager` runs out of time, setup stops it and fails naming the call and its bound. Checking the tools and the unpacked build, the emulator's swap and writing the AVD's config have no bound of their own, and only take seconds.
- `thumbjar run` waits up to 360 seconds for the emulator it booted to come online, finish booting and take the settings it gives it after boot.

These bounds assume adb processes exit after SIGKILL. When one does not, no later typing starts.

`thumbjar/vitest` exports the bounds for your own budgeting.

- `runStepWorstSeconds(keyboard, testCount)` is the longest one run of `thumbjar run` takes when it boots the emulator, the boot wait and the close of the emulator included. A retry is a second run.
- `countDeviceTests(source)` counts the tests in a test file's source.

`thumbjar run` counts the file's tests with `countDeviceTests` to cap the test stage. `countDeviceTests` counts `test(` and `test.fails(` calls at the start of a line. When that does not match what Vitest collects, for example with `test.for` or tests generated in a loop, declare the total, skipped tests included, and keep a collection test that checks the declaration against the count Vitest collects.

```ts
// thumbjar-test-count: 13
```

One run must cover the boot of the emulator, the read of the project's page URL, preparation, the test file, the final diagnostics and the close of the emulator. In thumbjar's own workflow that is 71 minutes for `ja` with 4 tests and 81 for `en` with 5, and the run step, which may retry, gets twice that, as `runMinutes` does above. Each added test adds up to 661 seconds to each run, so raise them when you add tests.

## Failures and flakes

Assertions never retry, and the device project sets `retry: 0`. The driver retries some faults on its own. See [cases.md](cases.md#retries).

Known sources of flakes are slow emulator boots, dropped Chrome DevTools connections and partial Gboard accessibility dumps. Keep them apart from assertions about your page's text and state.

When a job fails, download the artifact and start with `phases.log` and `timing.txt`. See [running.md](running.md#artifacts) for every file.
