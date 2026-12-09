# CI on GitHub Actions

Device tests run on GitHub's hosted runners: Android on `ubuntu-latest` with an x86_64 emulator, iOS on `macos-15` with the Simulator. thumbjar's own [`.github/workflows/device.yml`](../.github/workflows/device.yml) runs both and is a working example.

## Android

### The steps

Run thumbjar as plain workflow steps: `thumbjar setup android --with-kvm` prepares the runner, `thumbjar run` runs one device test file, and `actions/upload-artifact` uploads what the run wrote. The steps run the `thumbjar` your lockfile installs, so the workflow and the package never disagree on a version.

![thumbjar setup android installs the pinned emulator, then thumbjar run boots the emulator and runs the test file. If the run failed, thumbjar run reads timing.txt for the boot, the preparation and an adb check: when the device broke, it retries once on a fresh emulator; a test failing on a working device is not retried. The upload step then uploads what the run wrote to out/, verdict.json when the tests got that far, and the job fails if the tests failed. The job log has the full preparation output.](../assets/ci.svg)

```yaml
jobs:
  android:
    runs-on: ubuntu-latest
    timeout-minutes: 354
    strategy:
      fail-fast: false
      matrix:
        keyboard: [ja-JP, en-US, ru-RU]
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - run: npm ci
      - run: npm run build

      - run: npx thumbjar setup android --with-kvm
        timeout-minutes: 128

      - run: npx thumbjar run tests/${{ matrix.keyboard }}.test.ts
        timeout-minutes: 200

      - if: always()
        uses: actions/upload-artifact@v7
        with:
          name: thumbjar-android-${{ matrix.keyboard }}-${{ github.run_attempt }}
          path: out/
```

Run setup after checkout, Node setup, the install that brings in `thumbjar` and the build that writes the device project's page. Swap `npm ci` and `npm run build` for your package manager and page build. When the package is in a subdirectory, give the setup and run steps its `working-directory` and upload `<directory>/out/`. `out/` is under the Vitest root, so a config that sets `root` moves it.

[`thumbjar setup android --with-kvm`](host.md#thumbjar-setup-android):

- lets the runner's user open `/dev/kvm`, see [KVM](#kvm);
- installs platform-tools with `sdkmanager` if missing;
- installs the pinned emulator build after checking its archive's size and SHA-256, see [the pinned emulator](#the-pinned-emulator);
- installs the pinned Play Store system image if needed, after checking its licence acceptance and verifying the archive’s size and SHA-256. The download is about 1.9 GB;
- creates the `thumbjar` AVD;
- checks the uiautomator2 server jar that thumbjar ships.

`thumbjar run` finds the device project in the Vitest config that includes the file and takes the keyboard and page from it, see [running.md](running.md#thumbjar-run). It boots the `thumbjar` AVD with `-no-window -gpu swiftshader_indirect`, since the hosted runner sets no `DISPLAY`, runs the file, closes the emulator, and retries once on a fresh one when the first fails as infrastructure, see [the retry](#the-retry). One run step runs one file. Run several files as a matrix, one job each, and give each artifact its own name: two uploads of the same name in one workflow run fail the second.

The `google_apis_playstore` image comes with Chrome and Gboard. The job summary gets a table of each file's tests, since the setup file writes to `$GITHUB_STEP_SUMMARY`, see [vitest.md](vitest.md).

#### KVM

The emulator needs to open `/dev/kvm`. GitHub's hosted Ubuntu runners have it as `root:kvm` with mode `0660`, and the runner's user is not in the `kvm` group. With `--with-kvm`, when this user cannot read and write `/dev/kvm`, setup installs the udev rule GitHub documents for these runners with non-interactive `sudo -n`, which hosted runners allow without a password, and checks again:

```sh
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo -n tee /etc/udev/rules.d/99-kvm4all.rules
sudo -n udevadm control --reload-rules
sudo -n udevadm trigger --name-match=kvm
```

The rule lets every user on the machine open `/dev/kvm`. Setup prints the commands before it runs them. When sudo asks for a password, is missing, or `/dev/kvm` is still not usable afterwards, setup fails with the commands to run yourself. Without `--with-kvm`, setup changes nothing on the host and fails on an unusable `/dev/kvm` with the same commands. On a self-hosted runner, prefer adding the runner's user to the `kvm` group once and leaving `--with-kvm` out.

#### The pinned emulator

`thumbjar setup android` installs emulator 37.2.12, build `16428233`, since emulator 37.2.13 crashes during guest process cleanup. The build is fixed per thumbjar release.

Unless the SDK already has that build, setup streams the archive to a private file, unpacks it only once its size and SHA-256 match the pin, and swaps it in for `$ANDROID_HOME/emulator`, keeping the old emulator until the new one is in place. A mismatch fails setup and leaves the SDK as it was.

The install assumes one writer per SDK. If the job is killed during the swap, `$ANDROID_HOME/emulator` can be missing, with the old emulator left at `$ANDROID_HOME/.thumbjar-emulator-*/previous`: move it back to `$ANDROID_HOME/emulator`, or delete that `.thumbjar-emulator-*` directory and rerun the job to install the pin afresh.

#### The retry

The retry is `thumbjar run`'s own, in the one run step, see [running.md](running.md#the-retry). When the first run fails, `thumbjar run` reads its `timing.txt` and runs once more on a freshly booted emulator only when one of these happened.

- The emulator never booted.
- adb lost the device after boot.
- Gboard's Japanese keyboard setup failed, or its dictionary never loaded, on a device that was still reachable.

A test failure on a reachable device is never retried, and a retry is never retried. The run step fails when the run, its retry included, failed, and the upload runs anyway with `if: always()`. `thumbjar run` empties `out/` before the first run only. Before the retry it moves the first run's files to `out/attempt-1/`, all but `timing.txt`, `phases.log` and `emulator.log`, which hold both runs, the first's lines above the retry's. The artifact so has the retry's files in `out/` and the first run's in `out/attempt-1/`.

#### Workflow timeouts

thumbjar bounds every stage itself, and when one runs out of time it fails naming the stage that hung, see [time budgets](#time-budgets). `timeout-minutes` on the steps is an optional backstop. If you set it, use these values, so it never cuts a step off before thumbjar can say which stage hung.

- Setup: 128 minutes, including time for work outside its timed stages.
- The run step: 200 minutes for any test file, the retry included. `thumbjar run` stops itself after 195 minutes and closes the emulator it booted, so it always says why it ended before the step's timeout. Both runs share that time, so a retry late in a long run can be cut short, and `RUN TIMED OUT` then says why the first run failed.
- The job: 354 minutes, the steps' timeouts plus 21 minutes for checkout, Node, the install and the build. GitHub stops any job on a hosted runner at 360 minutes.

## iOS

### The steps

Run thumbjar as plain workflow steps on a `macos-15` runner: `thumbjar setup ios` prepares the Mac, `thumbjar run` runs one iOS test file, and `actions/upload-artifact` uploads what the run wrote.

```yaml
jobs:
  ios:
    runs-on: macos-15
    timeout-minutes: 343
    strategy:
      fail-fast: false
      matrix:
        keyboard: [en-US, ja-JP]
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - run: npm ci
      - run: npm run build

      - run: sudo xcode-select -s /Applications/Xcode_16.4.app/Contents/Developer

      - run: npx thumbjar setup ios
        timeout-minutes: 117

      - run: npx thumbjar run tests/ios/${{ matrix.keyboard }}.test.ts
        timeout-minutes: 200

      - if: always()
        uses: actions/upload-artifact@v7
        with:
          name: thumbjar-ios-${{ matrix.keyboard }}-${{ github.run_attempt }}
          path: out/
```

GitHub's macOS images carry several Xcodes, and the one `xcode-select -p` names is not always the one you want the Simulator and WebDriverAgent built against. Choose it in a step of its own, before setup.

[`thumbjar setup ios`](ios.md#thumbjar-setup-ios) checks for what it cannot install, a full Xcode, a working `xcrun simctl`, an installed iOS runtime and the `webdriverio` peer dependency, which your install step has to bring in, then creates the `thumbjar` simulator on the newest installed runtime and installs the pinned Appium and XCUITest driver into `~/.thumbjar/appium`. Setup itself needs no `sudo`, only the Xcode choice above does, and it changes nothing else on the runner: there is no KVM rule to install and nothing like Android's 1.9 GB system image to download, so it takes minutes rather than tens of them.

`thumbjar run` enables the project's keyboards, boots the simulator, opens Simulator.app, starts that Appium, serves the page and runs the file, then shuts the simulator down again. It retries once on a freshly booted simulator when the first run never booted one, when `simctl` lost it, or when no Safari session opened; a test failure is never retried. One run step runs one file, as on Android.

The first session on a runner builds and installs WebDriverAgent with Xcode before the simulator can run it, which has taken over seven minutes. That is inside the first test's own timeout, which is why an iOS test gets 1,500 seconds where an Android one gets 661, and why a file of more than three iOS tests does not fit `thumbjar run`'s 195-minute deadline. Keep iOS files to three tests and split the rest into their own matrix rows.

The artifact holds `sim.txt` with the simulator and the keyboards it came up with, and `appium.log`, next to the `timing.txt`, `phases.log`, `vitest.log` and `verdict.json` an Android job uploads.

### Workflow timeouts

As on Android, `timeout-minutes` is an optional backstop. If you set it, use these values.

- Setup: 117 minutes. Its bounded calls total 6,686 seconds (111 minutes and 26 seconds), and the cap adds 5 minutes for the checks and filesystem work outside them.
- The run step: 200 minutes, the same cap as on Android and for the same reason: `thumbjar run` stops itself after 195 minutes, here shutting down the simulator it booted.
- The job: 343 minutes, the steps' timeouts plus 21 minutes for checkout, Node, the install, the build and the Xcode choice.

## Time budgets

Every stage of thumbjar has a deadline. When it passes, thumbjar stops that stage and every process the stage started. They are caps, not expected durations.

- One `jar(context).run()` takes at most 636 seconds. The device project's test timeout is 661 seconds. Time spent waiting for earlier runs counts against it.
- Preparing the device takes at most 1,919 seconds for `ja-JP` and 1,252 seconds for non-composing keyboards such as `en-US` and `ru-RU`. That includes the text-layout walk on a fresh emulator, capped at 1,020 seconds for `ja-JP` and 420 seconds for non-composing keyboards, plus 10 seconds to stop. Rich-symbol discovery on demand counts toward the test's deadline.
- `thumbjar run` finds the file's device project in the Vitest config and collects the file's tests in at most 67 seconds: 60, 5 to stop and 2 of kill grace.
- The timed stages of `thumbjar setup android --with-kvm` total 7404 seconds (123 minutes and 24 seconds). Allow 37 seconds for `java -version`, 86 for the KVM rule, 1807 each for the two `sdkmanager` calls (installing platform-tools and accepting the system image licence), 510 for the pinned emulator, 3030 for the pinned system image (three 900-second downloads, two 15-second waits and a 300-second unzip) and 127 for `avdmanager create avd`. The Java and SDK tools' bounds include 5 seconds to stop and 2 seconds of kill grace. When `sdkmanager` or `avdmanager` runs out of time, setup stops it and reports the call and its bound. Filesystem work such as swapping in the verified image and writing the AVD config runs outside these timers.
- `thumbjar run` waits up to 360 seconds for the emulator it booted to come online, finish booting and take the settings it gives it after boot.
- The bounded calls of `thumbjar setup ios` total 6,686 seconds (111 minutes and 26 seconds). Allow 37 seconds for `xcode-select -p`, 307 for each of up to four `xcrun simctl` calls (reading the runtimes, the simulators and the device types, and creating the simulator) and 1,807 for each of up to three installs (`npm install appium`, and removing and installing the XCUITest driver, which builds WebDriverAgent's dependencies). Each bound includes 5 seconds to stop and 2 seconds of kill grace. The checks that read the filesystem, such as the one for `Simulator.app` and the installed versions, run outside these timers.
- One iOS session may spend 1,200 seconds opening: 900 for WebDriverAgent's launch and 300 for the setup Appium does around it. The iOS project's test timeout is 1,500 seconds, that start plus 300 seconds for the test's own typing. An iOS test makes one attempt, with no driver or transport retry.
- `thumbjar run` waits up to 900 seconds for each of the two boots the keyboard seeding needs, and up to 120 for the Appium it started to answer `/status`.

These bounds assume adb processes exit after SIGKILL. When one does not, no later typing starts.

`thumbjar run` asks Vitest which tests the file has, the way `vitest run` collects them, so `test.for` tables, tests made in a loop and tests inside `describe` all count. The test stage gets 661 seconds per test on Android and 1,500 on iOS, plus 100 seconds for Vitest to start and check the device and page on Android, and 70 on iOS, where there is no `adb` to ask for a device. The whole command, the retry included, stops after 195 minutes, which fits a worst case of 13 Android tests on `ja-JP` or three iOS ones.

## Failures and flakes

Assertions never retry, and the device project sets `retry: 0`. The driver retries some faults on its own. See [cases.md](cases.md#retries).

Known sources of flakes are slow emulator boots, dropped Chrome DevTools connections and partial Gboard accessibility dumps. iOS has no driver or transport retries at all, so a command Appium drops fails the test it was in. Keep them apart from assertions about your page's text and state.

When a job fails, download the artifact and start with `phases.log` and `timing.txt`. See [running.md](running.md#artifacts) for every file.
