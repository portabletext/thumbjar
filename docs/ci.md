# CI on GitHub Actions

Run Android device tests on GitHub's `ubuntu-latest` runners and iOS device tests on `macos-15` runners. thumbjar's own [`.github/workflows/device.yml`](../.github/workflows/device.yml) runs both platforms side by side.

## The workflow

If you enable [page recording](page.md#recording-a-timeline), uploading `out/` includes every `*.timeline.jsonl` with field text, markup and editor state. Exclude those files or use non-sensitive test data before copying this workflow.

Run thumbjar as plain workflow steps (`thumbjar setup`, `thumbjar run`, then `actions/upload-artifact`). Running the CLI from your lockfile keeps the workflow and package version in sync.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/ci-dark.svg">
  <img src="../assets/ci.svg" alt="thumbjar setup prepares the host, then thumbjar run boots the device and runs your command. If the run failed due to infrastructure, thumbjar run retries once on a freshly booted device; a command whose tests fail on a reachable device is not retried, except for the iOS no-session case. The upload step uploads out/, including verdict.json when tests ran.">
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

      - run: >-
          npx thumbjar run
          --device android
          --keyboard ${{ matrix.keyboard }}
          --page dist/index.html
          -- vitest run tests/${{ matrix.keyboard }}.test.ts
        timeout-minutes: 200

      - if: always()
        timeout-minutes: 5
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

      - run: >-
          npx thumbjar run
          --device ios
          --keyboard ${{ matrix.keyboard }}
          --page dist/index.html
          -- vitest run tests/ios-${{ matrix.keyboard }}.test.ts
        timeout-minutes: 200

      - if: always()
        timeout-minutes: 5
        uses: actions/upload-artifact@v7
        with:
          name: thumbjar-ios-${{ matrix.keyboard }}-${{ github.run_attempt }}
          path: out/
```

Swap `npm ci` and `npm run build` for your package manager and page build. If the package lives in a subdirectory, pass `working-directory` to the setup and run steps and upload `<directory>/out/`.

One `thumbjar run` step prepares one device for one keyboard, so a job per keyboard is a matrix with distinct artifact names, so uploads do not collide. The command itself can run as many files as you like. Each run's summary table is appended automatically to `$GITHUB_STEP_SUMMARY` (see [running.md](running.md#verdictjson)).

In thumbjar's own workflow, `iOS (en-US, tablet)` runs `thumbjar setup ios --tablet` once and `thumbjar run --device ios --form tablet` twice on the same iPad simulator. The first run checks Safari's Mac identity and touch points, types on a freshly walked keyboard and exercises a planted input bug. The second checks the first verdict's model and types with the cached key map. Each run has its own 195-minute deadline; the job's 343-minute cap bounds both together, so a slow first run can leave the second cut off by that cap before it reports why. The `thumbjar-ios-en-US-tablet-<attempt>` artifact contains the first run's diagnostics at its root and the second's under `cache/out/`.

The Android and iPhone en-US rows also run one intentionally failing specimen (`e2e/case-mistake/specimen.test.ts`) in a child `vitest run` on the row's prepared device, with a copy of the session whose out directory is `out/case-mistake-specimen/`. It taps the caret against text the page selected by script, catches the refusal, and the row's test asserts the file still fails with the case-mistake message. Its records stay out of the row's `verdict.json`; its output and records are uploaded with `out/`. The selection is made by the page, not by a native gesture.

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
- **Run:** `200` minutes on both platforms for any command, retry included. `thumbjar run` stops itself after `195` minutes, logs `RUN TIMED OUT` (naming the first run's failure if a retry was cut short) and closes any device it booted.
- **Job:** `354` minutes on Android (`128 + 200 + 5 + 21` for checkout, Node, install and build) and `343` minutes on iOS (`117 + 200 + 5 + 21`), both under GitHub's 360-minute hosted job limit.

## Time budgets

Every stage has a hard deadline (caps, not expected durations). When one expires, thumbjar stops the stage and its child processes.

| Stage                                   | Android                                                                                                                                                                                                                                | iOS                                                                                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Host setup (timed stages total)         | 7404 s (~123 min): `java -version` (37 s), `--with-kvm` (86 s), two `sdkmanager` calls (1807 s each), pinned emulator (510 s), pinned system image (3030 s: three 900 s downloads, two 15 s waits, 300 s unzip), `avdmanager` (127 s). | 6686 s (~111 min): `xcode-select -p` (37 s), up to four `xcrun simctl` calls (307 s each), up to three `npm` / Appium installs (1807 s each). |
| Device boot                             | 360 s (online, `sys.boot_completed`, wake screen, disable animations).                                                                                                                                                                 | 900 s for `simctl boot` and 900 s for `simctl bootstatus -b`; 60 s for `Simulator.app`; 120 s for Appium `/status`.                           |
| Device preparation                      | Up to 1919 s for `ja-JP` (includes 360 s dictionary load wait and 1020 s key walk) and 1252 s for non-composing keyboards such as `en-US` and `ru-RU` (includes 180 s warm-up and 420 s key walk).                                     | Covered by boot, `simctl` / `defaults` (300 s per call), `Simulator.app` (60 s) and Appium start (120 s).                                     |
| One `jar(context).run()` / test timeout | Worst case 636 s; `jarProject`'s test timeout 661 s. Rich-symbol search counts inside the 180 s attempt cap (up to 90 s).                                                                                                              | `jarProject`'s test timeout 1500 s (900 s WDA launch + 300 s session setup + 300 s test work).                                                |
| Your command                            | No cap of its own. Subtracting the modelled worst-case device work from the whole-run deadline leaves a single attempt about 9239 s (~154 min), about 13 tests at the 661 s timeout. Conservative: quicker preparation leaves more.    | The same subtraction leaves a single attempt about 5007 s (~83 min), about 3 tests at the 1500 s timeout.                                     |
| Whole `thumbjar run` (retry included)   | 195 minutes (11,700 s).                                                                                                                                                                                                                | 195 minutes (11,700 s).                                                                                                                       |

Android bounds assume `adb` processes exit on `SIGKILL`; if one does not, no later typing starts and the setup file fails the test file.

The command's figures are what the 195-minute deadline is left with once the worst-case device work is subtracted, for a single attempt. Nothing reserves them: your command runs until it exits or the shared deadline arrives, whichever comes first. A first attempt that fails spends time the retry no longer has, so size a suite well under the single-attempt figure if you want the retry to finish too.

## Failures and flakes

Assertions never retry (`retry: 0` in `jarProject`). For driver-level retries on Android, see [cases.md](cases.md#retries); for whole-run infrastructure retries on both platforms, see [running.md](running.md#the-retry).

- **Common Android flakes:** slow emulator boots, dropped Chrome DevTools connections, partial Gboard accessibility dumps.
- **Common iOS flakes:** cold WebDriverAgent builds on a fresh runner, Safari webview attach failures, iOS rewriting `AppleKeyboards` on boot.

Keep infrastructure flakes separate from page assertions. When a job fails, download the uploaded artifact and start with `verdict.json`, `phases.log` and `timing.txt` (see [running.md](running.md#artifacts)).
