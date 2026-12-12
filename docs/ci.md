# CI on GitHub Actions

Run Android device tests on GitHub's `ubuntu-latest` runners and iOS device tests on `macos-15` runners. thumbjar's own [`.github/workflows/device.yml`](../.github/workflows/device.yml) runs both platforms side by side.

## The workflow

Run thumbjar as plain workflow steps (`thumbjar setup`, `thumbjar run`, then `actions/upload-artifact`). Running the CLI from your lockfile keeps the workflow and package version in sync.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/ci-dark.svg">
  <img src="../assets/ci.svg" alt="thumbjar setup prepares the host, then thumbjar run boots the device and runs the test file. If the run failed due to infrastructure, thumbjar run retries once on a freshly booted device; a test failing on a reachable device is not retried. The upload step uploads out/, including verdict.json when tests ran.">
</picture>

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

      - run: npx thumbjar run tests/ios-${{ matrix.keyboard }}.test.ts
        timeout-minutes: 200

      - if: always()
        uses: actions/upload-artifact@v7
        with:
          name: thumbjar-ios-${{ matrix.keyboard }}-${{ github.run_attempt }}
          path: out/
```

Swap `npm ci` and `npm run build` for your package manager and page build. If the package lives in a subdirectory, pass `working-directory` to the setup and run steps and upload `<directory>/out/` (or the `out/` under your Vitest `root`).

One `thumbjar run` step runs one test file. Run multiple files as a matrix with distinct artifact names so uploads do not collide. Each file's summary table is appended automatically to `$GITHUB_STEP_SUMMARY` (see [vitest.md](vitest.md#the-setup-file)).

## Platform differences in CI

| Topic           | Android (`ubuntu-latest`)                                                                                                                                                                                                                                                                                         | iOS (`macos-15`)                                                                                                                                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runner setup    | `npx thumbjar setup android --with-kvm` opens `/dev/kvm` via `sudo -n`, installs `platform-tools`, the pinned emulator and API 36 Google Play image, and creates the `thumbjar` AVD (see [host.md](host.md#android)). On a self-hosted runner, add the runner user to the `kvm` group once and omit `--with-kvm`. | Select a full Xcode with `sudo xcode-select -s ...`, then run `npx thumbjar setup ios` to create the `thumbjar` simulator and install pinned Appium + XCUITest into `~/.thumbjar/appium` (see [host.md](host.md#ios)). Remember `webdriverio` in devDependencies. |
| Display / GUI   | Runs headless (`-no-window -gpu swiftshader_indirect`) when `DISPLAY` is unset.                                                                                                                                                                                                                                   | Disables hardware keyboard and launches `Simulator.app` for the selected Xcode.                                                                                                                                                                                   |
| Whole-run retry | Retries once on a fresh emulator when boot failed, `adb` lost the device, or Gboard setup or Japanese dictionary load failed on a reachable device (see [running.md](running.md#the-retry)).                                                                                                                      | Retries once on a freshly booted simulator when boot failed, `simctl` lost it, or no Safari session opened on a reachable simulator (under the four conditions in [running.md](running.md#the-retry)).                                                            |
| Step timeouts   | Setup `128` min, run `200` min, upload `5` min, job `354` min.                                                                                                                                                                                                                                                    | Setup `117` min, run `200` min, upload `5` min, job `343` min.                                                                                                                                                                                                    |

## Workflow timeouts

thumbjar bounds every stage internally and names the stage that hung when a cap expires. `timeout-minutes` on steps is an optional backstop; set it at or above the values below so GitHub Actions does not kill a step before thumbjar reports what hung.

- **Setup:** `128` minutes on Android, `117` minutes on iOS (covers each platform's bounded setup stages plus 5 minutes of headroom).
- **Run:** `200` minutes on both platforms for any test file, retry included. `thumbjar run` stops itself after `195` minutes, logs `RUN TIMED OUT` (naming the first run's failure if a retry was cut short) and closes any device it booted.
- **Job:** `354` minutes on Android (`128 + 200 + 5 + 21` for checkout, Node, install and build) and `343` minutes on iOS (`117 + 200 + 5 + 21`), both under GitHub's 360-minute hosted job limit.

## Time budgets

Every stage has a hard deadline (caps, not expected durations). When one expires, thumbjar stops the stage and its child processes.

| Stage                                   | Android                                                                                                                                                                                                                                | iOS                                                                                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Project lookup & test collection        | 67 s (60 s + 5 s stop + 2 s kill grace).                                                                                                                                                                                               | Same.                                                                                                                                         |
| Host setup (timed stages total)         | 7404 s (~123 min): `java -version` (37 s), `--with-kvm` (86 s), two `sdkmanager` calls (1807 s each), pinned emulator (510 s), pinned system image (3030 s: three 900 s downloads, two 15 s waits, 300 s unzip), `avdmanager` (127 s). | 6686 s (~111 min): `xcode-select -p` (37 s), up to four `xcrun simctl` calls (307 s each), up to three `npm` / Appium installs (1807 s each). |
| Device boot                             | 360 s (online, `sys.boot_completed`, wake screen, disable animations).                                                                                                                                                                 | 900 s for `simctl boot` and 900 s for `simctl bootstatus -b`; 60 s for `Simulator.app`; 120 s for Appium `/status`.                           |
| Device preparation                      | Up to 1919 s for `ja-JP` (includes 360 s dictionary load wait and 1020 s key walk) and 1252 s for non-composing keyboards such as `en-US` and `ru-RU` (includes 180 s warm-up and 420 s key walk).                                     | Covered by boot, `simctl` / `defaults` (300 s per call), `Simulator.app` (60 s) and Appium start (120 s).                                     |
| One `jar(context).run()` / test timeout | Worst case 636 s; Vitest test timeout 661 s. Rich-symbol search counts inside the 180 s attempt cap (up to 90 s).                                                                                                                      | Vitest test timeout 1500 s (900 s WDA launch + 300 s session setup + 300 s test work).                                                        |
| Test file stage (`N` collected tests)   | `661 * N + 100` s (includes 30 s `adb` check + grace, 5 s page check, 60 s Vitest startup).                                                                                                                                            | `1500 * N + 70` s (includes two 5 s global-setup HTTP checks, 60 s Vitest startup).                                                           |
| Whole `thumbjar run` (retry included)   | 195 minutes (11,700 s).                                                                                                                                                                                                                | 195 minutes (11,700 s).                                                                                                                       |

Android bounds assume `adb` processes exit on `SIGKILL`; if one does not, no later typing starts and the setup file fails the test file.

## Failures and flakes

Assertions never retry (`retry: 0` in `jarProject`). For driver-level retries on Android, see [cases.md](cases.md#retries); for whole-run infrastructure retries on both platforms, see [running.md](running.md#the-retry).

- **Common Android flakes:** slow emulator boots, dropped Chrome DevTools connections, partial Gboard accessibility dumps.
- **Common iOS flakes:** cold WebDriverAgent builds on a fresh runner, Safari webview attach failures, iOS rewriting `AppleKeyboards` on boot.

Keep infrastructure flakes separate from page assertions. When a job fails, download the uploaded artifact and start with `verdict.json`, `phases.log` and `timing.txt` (see [running.md](running.md#artifacts)).
