# thumbjar

## 1.2.1

### Patch Changes

- [#23](https://github.com/portabletext/thumbjar/pull/23) [`9929492`](https://github.com/portabletext/thumbjar/commit/992949220fb0277afc24259c5526d8db12749965) Thanks [@christianhg](https://github.com/christianhg)! - fix: write GitHub summaries without explicit project wiring

  The setup file `deviceProject` adds now appends each test file's outcome counts and table of tests to `$GITHUB_STEP_SUMMARY` when no `summaryFile` is given, so a GitHub Actions run gets them in its job summary without `summaryFile: process.env.GITHUB_STEP_SUMMARY`. A given `summaryFile` still wins, and nothing is written when neither is set.

- [#19](https://github.com/portabletext/thumbjar/pull/19) [`ba0e864`](https://github.com/portabletext/thumbjar/commit/ba0e864f00f61b3ee48a67a8534cd508b60f555a) Thanks [@christianhg](https://github.com/christianhg)! - fix: retry a failed Japanese keyboard setup on Android

  `thumbjar ci android retry` now retries once on a fresh emulator when Gboard's Japanese keyboard setup failed on a reachable device, as it already does when the Japanese dictionary never loads.

- [#21](https://github.com/portabletext/thumbjar/pull/21) [`a7ee8ec`](https://github.com/portabletext/thumbjar/commit/a7ee8ec3a4f38a21de3205468cc3615652cfce1d) Thanks [@christianhg](https://github.com/christianhg)! - fix: wait for the device to finish booting before preparing it

  `thumbjar prepare` now waits until `getprop sys.boot_completed` prints `1` before it reads or changes anything on the device, the Japanese boot capture included, and fails when it has not finished booting after 360 seconds, naming the device when adb reports its serial. The wait comes out of the prep's existing time limit. adb lists an emulator as `device` well before Android finished booting, and prepare then failed in confusing ways.

- [#24](https://github.com/portabletext/thumbjar/pull/24) [`8e4489c`](https://github.com/portabletext/thumbjar/commit/8e4489c8ab250679b7be8ff93cfe1a832970b74c) Thanks [@christianhg](https://github.com/christianhg)! - fix: warm up the configured page instead of editor.html

  `thumbjar run` and `thumbjar ci android run` now prepare the device against the `pageUrl` of the project given by `--project`, read from the Vitest config given by `--config`, instead of always `/editor.html`. They read it before any device work, in a separate process with the environment `vitest run` sets (`VITEST` and `TEST` set to `true`, `NODE_ENV` to `test` unless set), without running global setup or tests, and fail when the config has no such project, the project has no `pageUrl`, or Vitest does not resolve the config within 60 seconds. `runStepWorstSeconds` includes the read. A page with another name, such as `dist/index.html`, now works without other changes.

## 1.2.0

### Minor Changes

- [#14](https://github.com/portabletext/thumbjar/pull/14) [`7ca9c1c`](https://github.com/portabletext/thumbjar/commit/7ca9c1cc0d1f73ccde55246f4fa8bb596df45f84) Thanks [@christianhg](https://github.com/christianhg)! - feat: write a verdict.json for each device run

  thumbjar's setup file now writes `<outDir>/verdict.json` after each test file, merging every file of the run into it: each test's project and platform, its outcome, why it ended so, the first step of its last attempt that did not end `done`, the keys and events of each step, and the files its driver calls wrote in this run. The `Verdict` type from `thumbjar` describes it.

### Patch Changes

- [#16](https://github.com/portabletext/thumbjar/pull/16) [`db50def`](https://github.com/portabletext/thumbjar/commit/db50defb4088c5c49e2bfec69a9be2de33f4ecba) Thanks [@christianhg](https://github.com/christianhg)! - fix: verify the pinned emulator archive in the Android action

  `portabletext/thumbjar/android` passed `emulator-build` to the emulator runner, which downloads and unpacks that emulator with no digest check. The action now pins the archive of build `16428233`, its default, by URL, size and SHA-256. For that build it streams the archive, unpacks it only once both match and swaps it in for `$ANDROID_HOME/emulator`, and the runner gets no `emulator-build`. The archive is verified before it is installed; the runner's own `sdkmanager --install emulator` still runs before launch, and on hosted runners installs into `emulator-2`. The emulator's build is checked after boot and before any test, and again after the runs. Any other `emulator-build`, or an empty one, goes to the runner as before, with a warning that it is not verified. The install runs from the action itself, so it needs nothing new from the installed thumbjar. Raise the step's `timeout-minutes` by 9 for the install.

## 1.1.1

### Patch Changes

- [#15](https://github.com/portabletext/thumbjar/pull/15) [`5c83096`](https://github.com/portabletext/thumbjar/commit/5c830967f7591230d4f2bc91aaad2a55ca7ed0db) Thanks [@christianhg](https://github.com/christianhg)! - fix: pass the Android action's inputs to its scripts through env

- [#15](https://github.com/portabletext/thumbjar/pull/15) [`aea81ce`](https://github.com/portabletext/thumbjar/commit/aea81ced27f0bab390807339a82c3924be1e7468) Thanks [@christianhg](https://github.com/christianhg)! - fix: serve test pages on loopback only

## 1.1.0

### Minor Changes

- [#9](https://github.com/portabletext/thumbjar/pull/9) [`28b76a1`](https://github.com/portabletext/thumbjar/commit/28b76a148d3aaac00725be6df19f6892f34f6244) Thanks [@christianhg](https://github.com/christianhg)! - feat: add the Android GitHub action and thumbjar ci android

  `portabletext/thumbjar/android` runs a device test file on an Android emulator in GitHub Actions. It runs `thumbjar ci android run` inside the emulator runner. If the first emulator never booted, adb lost the device, or Gboard's Japanese dictionary never loaded, `thumbjar ci android retry` has the action retry once on a fresh emulator. A test failure is never retried.

- [#12](https://github.com/portabletext/thumbjar/pull/12) [`6ce6d1d`](https://github.com/portabletext/thumbjar/commit/6ce6d1dfa330856216fe54e70dac5b3fcf035352) Thanks [@christianhg](https://github.com/christianhg)! - feat: cache the Android SDK image and check the pinned emulator in the action

  `portabletext/thumbjar/android` now restores the emulator's system image from the actions cache, keyed by the revision `sdkmanager` would install, and saves it from passing runs on the default branch. `thumbjar ci android sdk-cache-key` computes the key. After the runs, `thumbjar ci android check-emulator` fails the action unless the SDK's emulator is the pinned `emulator-build`.

## 1.0.1

### Patch Changes

- [#5](https://github.com/portabletext/thumbjar/pull/5) [`6bdc798`](https://github.com/portabletext/thumbjar/commit/6bdc7983e52a6eadcbbace47db0d78ada38257e8) Thanks [@christianhg](https://github.com/christianhg)! - fix: add npm keywords
