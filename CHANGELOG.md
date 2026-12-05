# thumbjar

## 2.0.0

### Major Changes

- [#31](https://github.com/portabletext/thumbjar/pull/31) [`31ecdc7`](https://github.com/portabletext/thumbjar/commit/31ecdc7e5518a69130092588e749e7d403660674) Thanks [@christianhg](https://github.com/christianhg)! - feat!: `thumbjar run` takes the keyboard and page from the device project

  `thumbjar run` takes the keyboard and page from the device project in `--config` that includes the test file, so it no longer accepts `--keyboard`, `--page-dir`, `--project` or `--out-dir`, and fails on them like on any unknown flag. The diagnostics go to `out/` under the Vitest root.

- [#28](https://github.com/portabletext/thumbjar/pull/28) [`bcc6440`](https://github.com/portabletext/thumbjar/commit/bcc64409fc36e7c8df42df8148ca8d1e2d7be1e7) Thanks [@christianhg](https://github.com/christianhg)! - feat!: make the device project own keyboard and page configuration

  `deviceProject` now takes `keyboard` and `page` instead of `name`, `pageUrl`, `pageHint`, `outDir`, and `summaryFile`. `runOnDevice` takes only `steps` and an optional `page` override instead of `url` and `keyboard`. The project resolves both at test time from the provided context.

  To migrate:

  ```ts
  // Before — vitest.config.ts
  import {deviceProject} from 'thumbjar/vitest'

  export default defineConfig({
    test: {
      projects: [
        deviceProject({
          name: 'en',
          pageUrl: 'http://localhost:8765/editor.html',
          include: ['tests/en.test.ts'],
        }),
      ],
    },
  })

  // After
  export default defineConfig({
    test: {
      projects: [
        deviceProject({
          keyboard: 'en',
          page: 'page/editor.html',
          include: ['tests/en.test.ts'],
        }),
      ],
    },
  })
  ```

  ```ts
  // Before — test file
  await runOnDevice(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en',
    steps: [{type: 'enter'}],
  })

  // After
  await runOnDevice(context, {
    steps: [{type: 'enter'}],
  })
  ```

  - Project names are derived: `en`, `ja` for Android; `ios-en`, `ios-ja` for iOS.
  - Artifacts go to `{project root}/out` unconditionally.
  - A per-call `page` is a relative URL resolved against the project page; anything outside the page's directory throws before device work.
  - The job summary is written to `GITHUB_STEP_SUMMARY` only.
  - The page is opened on the port it is served on: `thumbjar run --port N` sets `THUMBJAR_PAGE_PORT` for the tests. Set it yourself when you run Vitest with `thumbjar serve --port N`.

- [#25](https://github.com/portabletext/thumbjar/pull/25) [`491dec9`](https://github.com/portabletext/thumbjar/commit/491dec9f797e936d042815ad9d473676e7c5e364) Thanks [@christianhg](https://github.com/christianhg)! - feat!: replace prefix initialization with page-owned starting state

  `runOnDevice` no longer takes `prefix`, and the driver no longer adds a `prefix` search parameter to the page URL on Android or iOS. It opens the URL as given. The page owns the field's starting text: type it with a `compose` step, create it when the page loads, or set it with an action the page defines. thumbjar defines no actions of its own.

  To migrate a call with a non-empty `prefix`, move the text into a page step that runs first:

  ```ts
  // Before
  await runOnDevice(context, {
    url,
    keyboard: 'en',
    prefix: 'foo',
    steps: [{type: 'enter'}],
  })

  // After
  await runOnDevice(context, {
    url,
    keyboard: 'en',
    steps: [{type: 'page', action: 'load', args: 'foo'}, {type: 'enter'}],
  })
  ```

  The page defines the `load` action:

  ```ts
  recordInput({
    field,
    getText: () => field.textContent,
    actions: {
      load: (text) => {
        field.textContent = String(text)
        // Put the caret after the text, where the keyboard types next.
        const selection = window.getSelection()
        selection?.selectAllChildren(field)
        selection?.collapseToEnd()
      },
    },
  })
  ```

  - Remove `prefix: ''` from calls that had no starting text.
  - The load is `run.steps[0]`, so assertions on the steps after it shift by one.
  - A digit the field held before the first step is no longer taken for a mistap. Cases with a page step still skip the digit check.
  - The result JSON no longer has a `prefix` field.

- [#52](https://github.com/portabletext/thumbjar/pull/52) [`52bd9ec`](https://github.com/portabletext/thumbjar/commit/52bd9ec40b980c5943cea5e247907e37248de30e) Thanks [@christianhg](https://github.com/christianhg)! - feat!: run thumbjar in CI as plain setup and run steps

  The `portabletext/thumbjar/android` GitHub action is gone. Run thumbjar in CI as plain steps instead, after the steps that install your dependencies and build the page:

  ```yaml
  - run: npx thumbjar setup --with-kvm
  - run: npx thumbjar run tests/ja.test.ts
  - if: always()
    uses: actions/upload-artifact@v7
    with: {name: thumbjar, path: out/}
  ```

  To migrate, replace the `uses: portabletext/thumbjar/android@v2` step with these three. Its `test` input becomes `thumbjar run`'s file, `config` becomes `--config`, `api-level` becomes `thumbjar setup --api`, and `working-directory` becomes the steps' `working-directory`, with the upload's `path` under it. `thumbjar run` still retries once on a fresh emulator when the first fails as infrastructure. Name the artifact yourself: the action's `thumbjar-android-<test>-api<level>-<attempt>` name is no longer made for you. See docs/ci.md.

  `thumbjar setup --with-kvm`, on Linux, lets every user open `/dev/kvm` when yours cannot, as on GitHub's hosted Ubuntu runners. It installs the udev rule the action used with `sudo -n`, prints the commands as it runs them, and checks again. It fails with the commands to run yourself when sudo needs a password or is missing, or `/dev/kvm` is still not usable. Without the flag, setup now fails on Linux when `/dev/kvm` is missing or your user cannot open it, and prints those commands. On macOS the flag does nothing.

  `thumbjar setup` now also fetches the uiautomator2 server jar into the package's cache, trying three times. The `thumbjar fetch-u2-jar` command is gone. The driver still fetches the jar on first use when setup has not.

  The action's SDK cache is gone, with nothing in its place: on a fresh `ubuntu-latest` runner `thumbjar setup` takes about a minute, most of it the system image's download. The internal `thumbjar ci android` commands are gone too.

- [#33](https://github.com/portabletext/thumbjar/pull/33) [`cfbfe83`](https://github.com/portabletext/thumbjar/commit/cfbfe833cc5f75ebc7b1b03ca8614a31aae3dca9) Thanks [@christianhg](https://github.com/christianhg)! - feat!: export only the run budget from `thumbjar/vitest`

  `thumbjar/vitest` no longer exports `deviceTestFileSeconds`,
  `prepWorstSeconds`, `EMULATOR_BOOT_SECONDS` or
  `FETCH_U2_JAR_WORST_SECONDS`. Use `runStepWorstSeconds(keyboard, testCount)`
  for one `thumbjar run`'s cap, and `countDeviceTests(source)` to count a
  file's tests.

### Minor Changes

- [#50](https://github.com/portabletext/thumbjar/pull/50) [`2661c1b`](https://github.com/portabletext/thumbjar/commit/2661c1b1e7f46380f4a8de400b42b54aee039658) Thanks [@christianhg](https://github.com/christianhg)! - feat: `thumbjar run` boots a headless emulator in CI and retries once on infrastructure failures

  `thumbjar run` now retries once by itself on a fresh emulator when the
  emulator it booted never came up, adb lost it, or Gboard's Japanese setup
  failed or its dictionary never loaded, also outside CI. A test failure on a
  working device is never retried. On Linux with no `DISPLAY` it boots the
  emulator without a window, and after every boot it turns off the device's
  animations. `runStepWorstSeconds` now counts the run's own boot and close of
  the emulator.

  Before the retry, `thumbjar run` moves the first run's files to
  `out/attempt-1/`, all but `timing.txt`, `phases.log` and `emulator.log`, which
  hold both runs, so the retry no longer overwrites the first run's logs and
  captures. A boot that runs out of time says whether Android never finished
  booting or which command after boot had not returned.

  `thumbjar setup` creates the `thumbjar` AVD in `ANDROID_AVD_HOME`, else `avd`
  in `ANDROID_USER_HOME`, else `~/.android/avd`, and `thumbjar run` boots it from
  there. Before, `avdmanager` put it under `XDG_CONFIG_HOME` when that was set,
  as on GitHub's ubuntu-24.04 runners, where setup then failed and the emulator
  could not find it.

- [#60](https://github.com/portabletext/thumbjar/pull/60) [`6acb09e`](https://github.com/portabletext/thumbjar/commit/6acb09e9198a1cc17f573be1cc33db54b2a75f24) Thanks [@christianhg](https://github.com/christianhg)! - feat: run `backspace` steps on the iOS Simulator

  Cases with `backspace` steps now run on the iOS Simulator instead of being skipped. A backspace step taps the Delete key `times` times, once by default, and records what the page did after it.

- [#59](https://github.com/portabletext/thumbjar/pull/59) [`0be02c7`](https://github.com/portabletext/thumbjar/commit/0be02c7544729ec9c7dbf635443d70633492e1b6) Thanks [@christianhg](https://github.com/christianhg)! - feat: run `enter` steps on the iOS Simulator

  Cases with `enter` steps now run on the iOS Simulator instead of being skipped. An enter step taps Return and records what the page did after it. Cases with `backspace` steps are still skipped on iOS.

- [#57](https://github.com/portabletext/thumbjar/pull/57) [`a2bc76b`](https://github.com/portabletext/thumbjar/commit/a2bc76ba93915ea8ae6e3b06125df903654518a7) Thanks [@christianhg](https://github.com/christianhg)! - feat: run `page` steps on the iOS Simulator

  A case with `{type: 'page', action, args}` steps now runs on the iOS Simulator instead of being skipped. As on Android, each step awaits the action the page registered in `recordInput({actions})` with its `args`, or `null` without them, for up to 10 seconds, and records the field's text, selection, focus, state and events after it.

  An unknown action or a handler that throws fails the step as a page exception, as on Android. The message carries the error's stack when Safari gives one. The exception is not retried and fails the test file, also when the test times out while the driver cleans up after it. An action that does not settle within 10 seconds fails the step with a message naming the action.

  `enter` and `backspace` steps still skip the case on iOS.

- [#34](https://github.com/portabletext/thumbjar/pull/34) [`8e7f11c`](https://github.com/portabletext/thumbjar/commit/8e7f11c69b47343a67dc9bc89a4fc784c8ae8855) Thanks [@christianhg](https://github.com/christianhg)! - feat: boot the thumbjar emulator in thumbjar run when no device is running

  `thumbjar run` now picks its device: the one `ANDROID_SERIAL` names,
  else a running emulator of the `thumbjar` AVD, else it boots the
  `thumbjar` AVD in a window and closes it when the run ends, whether the
  tests pass or fail, preparation fails, or you press Ctrl-C. It never
  closes a device it did not boot, and ignores every other device. When it
  cannot boot, it says whether `emulator` is missing from `PATH` or the
  AVD does not exist, and how to create it. If the emulator it booted
  cannot be stopped, it says so and exits with 1.

  If you start the emulator yourself, set `ANDROID_SERIAL` or name its
  AVD `thumbjar` so that `thumbjar run` uses it. With
  reactivecircus/android-emulator-runner, add `avd-name: thumbjar`.

- [#29](https://github.com/portabletext/thumbjar/pull/29) [`819bf77`](https://github.com/portabletext/thumbjar/commit/819bf7766fd382197c61d3e4d77a6962298742f0) Thanks [@christianhg](https://github.com/christianhg)! - feat: derive thumbjar run from the matching device project

  `thumbjar run <file> [--config <file>] [--port <n>]` finds the one
  Android device project in the Vitest config (`vitest.config.ts` by
  default) whose test files include `<file>`. It serves the directory of
  that project's page, prepares the device for its keyboard, runs exactly that
  file in that project and writes everything to `out/` under the Vitest
  root. It fails before any device work when no device project or more
  than one includes the file, when the project is iOS, or when the page
  is missing.

- [#36](https://github.com/portabletext/thumbjar/pull/36) [`9cebcb8`](https://github.com/portabletext/thumbjar/commit/9cebcb85b35ead637b21adb947aa9057159f0523) Thanks [@christianhg](https://github.com/christianhg)! - feat: add thumbjar setup to install the emulator and create the thumbjar AVD

  `thumbjar setup [--api 36]` gets macOS on Apple Silicon or Linux x86_64
  ready to run the emulator. It checks for Java 17 or later and the
  Android SDK command-line tools (`sdkmanager`, `avdmanager`) of the SDK
  it installs into and for `unzip`, and when one is missing prints the command that
  installs it and exits 1. It then installs platform-tools and the API 36
  Play Store system image for the host's CPU, emulator 37.2.12 (build
  16428233, the build this thumbjar release pins, once its archive's size and
  SHA-256 match), and creates the `thumbjar` AVD: `pixel_6`, 4096 MB of
  RAM, 4 cores and a 512 MB heap, as in CI. Each item already in place
  prints ✓ and is left unchanged, so a second run changes nothing. See
  docs/host.md.

- [#39](https://github.com/portabletext/thumbjar/pull/39) [`1de8ec8`](https://github.com/portabletext/thumbjar/commit/1de8ec835fac0878180d44d33016e6b463379b5e) Thanks [@christianhg](https://github.com/christianhg)! - feat: type any character on Gboard's symbol pages in a compose step's `text`

  A `compose` step's `text` now types any character Gboard shows a key for on its symbol pages, not only `-`, space, `#` and `*`. On English that is the symbol page: the digits and `@ # $ _ & - + ( ) / * " ' : ; ! ? , .`. On Japanese QWERTY it is the number pad and the 記号キーボード panel's 一般 tab: the digits, `( .`, space, ASCII punctuation such as `# * @ ! ? ~ | \ [ ] { } < >`, and `“ ” ‘ ’ ・ ¡ ¿ € £ ¢ © ® ™ ℃ ° § † ‡ ‥ … ‰`. The panel is scrolled when its grid cuts a key off, and its tabs are switched when the one shown lacks the key: Gboard reopens the panel on 履歴, the keys typed last. Typing takes Gboard back to the letters even when the step fails, so a failure does not leave the next test on a symbol page.

  ```ts
  steps: [{type: 'compose', text: '# **bold** (x)!', commit: 'none'}]
  ```

  The keys are read off Gboard's live pages as the step types. A key counts when it is labelled with its character, or with a name thumbjar knows for it. The panel's `円記号`, `華氏` and `数記号` are not used, since their names do not say which character they type. A character with no such key fails the step. A capital letter, a letter on Japanese QWERTY or a control character is still skipped as unsupported. On Japanese QWERTY, type kana with `letters` as before.

- [#49](https://github.com/portabletext/thumbjar/pull/49) [`f143a86`](https://github.com/portabletext/thumbjar/commit/f143a8692b3e9288670962f6c79be707e1232333) Thanks [@christianhg](https://github.com/christianhg)! - feat: type capitals in a compose step's text with Gboard's Shift key

  A `compose` step's `text` on English now types exactly the case it is given: before each letter the driver reads Gboard's Shift state off its letter keys, which show capitals while Shift is on, and taps Shift when the letter wants the other case. `text: 'Hello World'` types `Hello World`, and `text: 'hello'` types `hello` at the start of a field, where Gboard capitalises the first letter by itself, by turning that Shift off first.

  ```ts
  steps: [{type: 'compose', text: 'Hello World', commit: 'none'}]
  ```

  A space between two letters, as in `Hello World`, is typed on Gboard's symbol page, which Gboard leaves by itself after Space only when another key typed there first. The driver now reads where Gboard went after such a Space instead of assuming the letters, which before failed the step with `Gboard did not show layout 'letters'`.

  `letters` is unchanged: it names keys by their lowercase letter and leaves the case to Gboard. Japanese is unchanged.

- [#37](https://github.com/portabletext/thumbjar/pull/37) [`410ebcd`](https://github.com/portabletext/thumbjar/commit/410ebcd9708202dea454c3239facaf6ce53bb0c1) Thanks [@christianhg](https://github.com/christianhg)! - feat: type # and * in a compose step's text on Gboard

  A compose step's `text` now types `#` and `*` on English and Japanese Gboard, so a test can type Markdown shortcuts such as `# `. On English, `text: '**bold**'` types the whole shortcut. On Japanese, `text` types only the symbols, so the letters go in a separate `letters` step.

### Patch Changes

- [#45](https://github.com/portabletext/thumbjar/pull/45) [`76d73c3`](https://github.com/portabletext/thumbjar/commit/76d73c3e81afae9bcdab5fb0838c1eec8e7ee8b9) Thanks [@christianhg](https://github.com/christianhg)! - fix: fail early, naming the fix, when Gboard's Japanese dictionary file stays broken

  Preparing for the Japanese keyboard no longer waits 360 seconds with a generic failure when Gboard logs `Failed to load data [Status::MMAP_FAILURE(4)]` for its `mozcdata-<version>.data` file and loads nothing in the 20 seconds after. It then fails with a message that names the file and the fix: `adb shell pm clear com.google.android.inputmethod.latin`, then run again.

- [#43](https://github.com/portabletext/thumbjar/pull/43) [`aaf14b7`](https://github.com/portabletext/thumbjar/commit/aaf14b7cddaabb85a48d6ad167cd485887d0d7ed) Thanks [@christianhg](https://github.com/christianhg)! - fix: name the composing text when Gboard does not offer a compose step's candidate

  When Gboard does not offer the candidate a compose step commits, the error now says what the field held once the step's letters were typed, as in `Gboard did not offer the candidate '今日' in step 1 with 'みょう' composing, candidates [...]`, and the `typed` progress line says it too. A fault reading `with 'きょう' composing` means the letters went in right and the text changed afterwards; `with 'みょう' composing` means a letter tap landed on the wrong key. Until now only the candidates were named, and the step's screenshot and records are overwritten by the next run under the same name, so a one-off failure could not be told apart.

- [#40](https://github.com/portabletext/thumbjar/pull/40) [`caba2d0`](https://github.com/portabletext/thumbjar/commit/caba2d0a50a69fdcfc13d19847ad5d223ff3809c) Thanks [@christianhg](https://github.com/christianhg)! - fix: switch Gboard back to English for an English run after a Japanese one

  An English run on an emulator that last ran Japanese tests now works. Gboard remembers the last language it showed, so the English warm-up used to type `hello` on the Japanese layout, get `へっぉ`, and fail prep with "none of 3 attempts gave Hello". Each English run now taps Gboard's language key until the English layout shows before it types.

- [#30](https://github.com/portabletext/thumbjar/pull/30) [`69090b1`](https://github.com/portabletext/thumbjar/commit/69090b1ed2235dc5f595648681181334d82cb377) Thanks [@christianhg](https://github.com/christianhg)! - fix: put out/ under the top-level Vitest root in global setup

- [#45](https://github.com/portabletext/thumbjar/pull/45) [`20cca97`](https://github.com/portabletext/thumbjar/commit/20cca971508fcb32501c277397943572e90bfb8d) Thanks [@christianhg](https://github.com/christianhg)! - fix: confirm the Japanese dictionary on a reused emulator by restarting Gboard

  `thumbjar run` for a Japanese test file no longer waits 360 seconds and fails with `Gboard's Japanese dictionary never loaded on this boot` on a `thumbjar` emulator that was already running, whose device log had dropped the earlier load. On such an emulator, when Japanese was already set up, preparation now force-stops Gboard, selects it again and raises it in Japanese, waits for the load Gboard logs after the restart, and checks that the restarted Gboard rebuilt its Japanese session after that load.

- [#41](https://github.com/portabletext/thumbjar/pull/41) [`44a2687`](https://github.com/portabletext/thumbjar/commit/44a2687cf9835bfaaa6a0a2aaad165f245a09200) Thanks [@christianhg](https://github.com/christianhg)! - fix: skip Japanese setup on an emulator that already has it

  Preparing for the Japanese keyboard no longer fails with `could not leave QWERTY as the only Japanese layout` on an emulator where an earlier run already set it up. When Gboard's only Japanese layout is already QWERTY, preparation leaves Gboard's settings alone and logs `JA_SETUP already set up` in `ja-setup.log`.

- [#42](https://github.com/portabletext/thumbjar/pull/42) [`f6c0197`](https://github.com/portabletext/thumbjar/commit/f6c0197d97ce6f7a2bf1f147e6a31c0dba380d2e) Thanks [@christianhg](https://github.com/christianhg)! - fix: stop `thumbjar run` crashing with `kill EPERM` after the tests pass on macOS

  On macOS a run whose tests passed could die with `Error: kill EPERM` right after they finished, exit with status 1, and leave the emulator it booted running. When thumbjar cleaned up the process group of a step that had already ended, macOS reported EPERM where Linux reports ESRCH, and thumbjar treated it as an error. thumbjar now treats both as "nothing left to stop", so the run closes the emulator and exits with the tests' status.

- [#47](https://github.com/portabletext/thumbjar/pull/47) [`9e44d9c`](https://github.com/portabletext/thumbjar/commit/9e44d9c55ec121f5685ceec7e9ba3d45cf42699c) Thanks [@christianhg](https://github.com/christianhg)! - fix: `thumbjar run` shows its stages in a terminal as a short, coloured checklist

- [#38](https://github.com/portabletext/thumbjar/pull/38) [`1d2fe23`](https://github.com/portabletext/thumbjar/commit/1d2fe2376169ade67a825940c7e1cffd3fe72b8c) Thanks [@christianhg](https://github.com/christianhg)! - fix: find adb and the emulator in the Android SDK in thumbjar run

  `thumbjar run` now uses the `adb` and `emulator` of your Android SDK, at
  `ANDROID_HOME` or `ANDROID_SDK_ROOT`, or by default at
  `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux, so they no
  longer have to be on `PATH`. It falls back to the ones on `PATH`, and
  fails naming both places when neither has them. When both have them, the
  SDK's `adb` and `emulator` win over those on your `PATH`.

- [#51](https://github.com/portabletext/thumbjar/pull/51) [`083cd8a`](https://github.com/portabletext/thumbjar/commit/083cd8a82d7b5732bb269636dcd776a9ca79b8a4) Thanks [@christianhg](https://github.com/christianhg)! - fix: stop thumbjar setup's sdkmanager and avdmanager calls when they hang

  `thumbjar setup` now gives `sdkmanager` 30 minutes to install platform-tools and the system image, enough for a cold download of the 1.5 GB image and for reading the licences it asks about, and `avdmanager` 2 minutes to create the AVD. A call that runs out of time is stopped, together with every process its launcher started, and setup fails naming it, for example "sdkmanager did not finish within 30 minutes installing platform-tools and system-images;android-36;google_apis_playstore;x86_64". Before, a hung call kept setup waiting until the job's own timeout. Setup as a whole now takes at most 42 minutes.

- [#44](https://github.com/portabletext/thumbjar/pull/44) [`64cd045`](https://github.com/portabletext/thumbjar/commit/64cd045db49d57e939d08766d37f62b8c11ed0ab) Thanks [@christianhg](https://github.com/christianhg)! - fix: `thumbjar run` empties `out/` before a run, so it only holds that run's files

  `out/` was never emptied, so a test that failed and then passed in a later run kept the earlier failure's `<name>-fail.xml` and screenshot beside the passing run's `<name>.json`, `-keyboard.xml` and screenshots. The files looked like one run but mixed two. `thumbjar run` now empties `out/` under the Vitest root before it writes anything, as test runners usually do, unless `out/` is a symlink, which it leaves as it is. A plain `vitest run`, which the iOS tests use, does not. Artifact names and `verdict.json` are unchanged.

- [#46](https://github.com/portabletext/thumbjar/pull/46) [`fe4639d`](https://github.com/portabletext/thumbjar/commit/fe4639dab806fd54bb58c06031f0c97cf672ac39) Thanks [@christianhg](https://github.com/christianhg)! - fix: `thumbjar run` prints a short summary in a terminal and keeps the full log in `out/`

  In a terminal, `thumbjar run` printed every `PHASE` line and all of preparation's output, the diagnose dump among it, before Vitest's report. It now prints one line per stage you wait on, the device, preparation and the test file, and sends preparation's output to `prepare.log` in `out/` instead. Only the lines that say a stage went as it should are kept back, so failures are still printed in full: a failed preparation prints its reason and everything it wrote to `prepare.log`, and a failed run names the `out/` directory holding the detail. Output off a terminal, in CI and through a pipe, is unchanged.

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
