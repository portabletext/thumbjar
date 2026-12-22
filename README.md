<img src="assets/logo.svg" alt="thumbjar logo: a fingerprint shaped like a jar" width="96">

# thumbjar

> Nothing is simulated except the finger.

Test rich text editors against a real Android or iOS keyboard.

Write a Vitest test that types on a real phone keyboard into your page and get back what your editor ended up with. thumbjar taps Gboard keys in an Android emulator, or the iOS keyboard in the iOS Simulator, and returns the text, the selection and the `keydown`, `keyup`, input and composition events recorded on the field to your test.

Rich text editors break on mobile keyboards in ways desktop tests never see. Real phone keyboards compose words, offer conversion candidates, autocorrect and react when the page mutates the DOM mid-composition. Synthetic events from Playwright or jsdom skip all of that. thumbjar lets you catch those bugs in a test instead of by hand.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <img src="assets/architecture.svg" alt="A Vitest test on your machine starts a jar(context) chain. On Android, it taps Gboard keys through uiautomator2 and reads the page in Chrome over the Chrome DevTools Protocol. On iOS, it goes through an Appium XCUITest server on your machine, which taps the iOS keyboard through WebDriverAgent and reads the page in Safari over WebDriver.">
</picture>

Your test, your page and `connectJar` are the same on both platforms. The Vitest project you add in [A first test](#a-first-test) picks the device and keyboard.

## Install

Requires Node 24 or later.

```sh
npm install --save-dev thumbjar vitest
```

Vitest is an optional peer dependency: `thumbjar` itself (`openJar`) runs under any test runner, and `thumbjar/vitest` (`jar`, `jarProject`, `jarTarget`) needs Vitest.

Then prepare your machine once for each platform you test on:

| Platform                                | Prerequisites                                                                                       | One-time setup               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------- |
| **Android** (macOS arm64, Linux x86_64) | Java 17+, Android SDK command-line tools (`sdkmanager`, `avdmanager`), `unzip`, `/dev/kvm` on Linux | `npx thumbjar setup android` |
| **iOS** (macOS)                         | Full Xcode, an iOS Simulator runtime, `npm install --save-dev webdriverio`                          | `npx thumbjar setup ios`     |

`thumbjar setup android` installs `platform-tools`, the pinned emulator and API 36 Google Play image, and creates the `thumbjar` AVD. `thumbjar setup ios` creates the `thumbjar` simulator and installs pinned Appium and XCUITest into `~/.thumbjar/appium`. `thumbjar run` boots the device and, on iOS, starts Appium automatically (reusing a running device or Appium server on port 4723 when present). See [docs/host.md](docs/host.md).

## A first test

### 1. Connect your page

Bundle `connectJar` from `thumbjar/page` into the page you serve.

```ts
import {connectJar} from 'thumbjar/page'

const field = document.querySelector<HTMLElement>('[contenteditable]')!

connectJar({field, getText: () => field.textContent})
```

### 2. Add device projects to Vitest

Add one `jarProject` per platform and keyboard. Each test file belongs to one device project, so put Android and iOS tests in separate files or folders.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        device: 'android',
        keyboard: 'ja-JP',
        include: ['tests/android/ja-JP.test.ts'],
      }),
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
        include: ['tests/ios/ja-JP.test.ts'],
      }),
    ],
  },
})
```

- **Android** (`device: 'android'`): any regional BCP-47 tag Gboard offers (`en-US`, `ja-JP`, `ru-RU`, …), with an optional `layout` name from Gboard settings (Japanese uses romaji QWERTY only).
- **iOS** (`device: 'ios'`): `en-US` or `ja-JP`. The default `form: 'phone'` uses an iPhone and names the project `ios-<keyboard>`.

For an iPad Pro 11-inch in portrait (a landscape simulator is refused), set `form: 'tablet'` and `keyboard: 'en-US'` in the iOS project. Run `npx thumbjar setup ios --tablet` to add `thumbjar-tablet`, then pass `--form tablet` to `thumbjar run --device ios` (see [the example](docs/ios.md#phone-or-tablet)). Other iPads are not supported. `form` is iOS-only. If you set `THUMBJAR_IOS_UDID`, the simulator must match the requested form. Run one simulator at a time. `jarTarget()` reports the project's form; `ranOn.model` in the verdict gives the exact model.

See [docs/vitest.md](docs/vitest.md) for all options.

### 3. Write a test

The same test runs on Android (`tests/android/ja-JP.test.ts`) and iOS (`tests/ios/ja-JP.test.ts`).

```ts
import {jar} from 'thumbjar/vitest'
import {expect, test} from 'vitest'

test('kyou converts to 今日', async (context) => {
  const run = await jar(context).thumb.keys('kyou').pick('今日').run()

  expect(run.text).toEqual('今日')
})
```

See [docs/cases.md](docs/cases.md#platform-differences) for steps, `.type(text)` and the few places where Android and iOS differ (such as uncommitted composition and driver retries). After a page step loads text, `.tapCaret()` taps the caret natively so the keyboard reads that text, as it does once a user taps into the field ([Tapping the caret](docs/cases.md#tapping-the-caret)). `.tap(at)` and `.longPress(at)` touch the middle of grapheme `at` of the field's text natively; on iOS a long press places the caret, as on a real iPhone, where Android selects the word ([Tapping and long-pressing the text](docs/cases.md#tapping-and-long-pressing-the-text)).

Use `.thumb.doubleTap(8).tapPage('#annotate')` to select text and tap a page control. The platform chooses the range; read the double tap's `selectionAfter`. If a native menu or keyboard covers the button's middle, `.tapPage` refuses without touching. A trusted pointerdown confirms arrival, not a click ([Selecting and tapping page controls](docs/cases.md#selecting-and-tapping-page-controls)).

### 4. Build and run

Build your page into `dist/`, then run your tests with `thumbjar run`.

```sh
# Android
npx thumbjar run --device android --keyboard ja-JP --page dist/index.html \
  -- vitest run tests/android/ja-JP.test.ts

# iOS
npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html \
  -- vitest run tests/ios/ja-JP.test.ts
```

`thumbjar run` serves the page's directory and waits for the page to answer before booting and preparing the `thumbjar` AVD or simulator (and starting Appium on iOS). It runs the command after `--`, writes diagnostics and `verdict.json` to `out/`, and closes any device it booted. The command is yours: `vitest run`, `node --test` or a script of your own, and `thumbjar run` exits with its status. See [docs/running.md](docs/running.md).

Only one `thumbjar run` at a time can use the same `out/` directory, even through a symlink. A second run exits with `1` before device selection and prints the reason on stderr. It leaves `out/` unchanged, so any verdict there is not for the refused run. See [how local runs share output](docs/running.md#thumbjar-run).

To test a page a dev server serves, with no build, give `thumbjar run` its URL and the command that serves it. `thumbjar run` starts the server, waits for the page and stops the server when the run ends:

```sh
npx thumbjar run --device android --keyboard en-US --url http://localhost:5173/ \
  --server 'vite --host 127.0.0.1 --port 5173 --strictPort' -- vitest run tests/android/en-US.test.ts
```

See [a page from a dev server](docs/running.md#a-page-from-a-dev-server) for Vite.

The browser is not reset between tests: its site data (cookies, storage, cache) carries over, on iOS also to later runs on a reused simulator. See [what carries over between tests](docs/running.md#what-carries-over-between-tests).

## CI on GitHub Actions

Run the same commands as plain steps on `ubuntu-latest` (Android) and `macos-15` (iOS). See [docs/ci.md](docs/ci.md) for full workflows, timeouts and time budgets.

```yaml
# Android job (runs-on: ubuntu-latest)
- run: npx thumbjar setup android --with-kvm
- run: >-
    npx thumbjar run --device android --keyboard ja-JP --page dist/index.html
    -- vitest run tests/android/ja-JP.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar-android, path: out/}

# iOS job (runs-on: macos-15)
- run: sudo xcode-select -s /Applications/Xcode_16.4.app/Contents/Developer
- run: npx thumbjar setup ios
- run: >-
    npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html
    -- vitest run tests/ios/ja-JP.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar-ios, path: out/}
```

## Agent skill

For coding agents that write and run thumbjar tests in your project, install the thumbjar skill:

```sh
npx skills add portabletext/thumbjar
```

## Docs

- [Host setup](docs/host.md): `thumbjar setup <android|ios>`, KVM on Linux, pinned emulator and Appium install.
- [Setting up the page](docs/page.md): `connectJar`, the field, starting text and recorded events.
- [Configuring Vitest](docs/vitest.md): `jarProject`, reading the project's device with `jarTarget()`, global setup, the setup file, expecting a page exception and testing that a test fails.
- [Writing cases](docs/cases.md): `jar(context)`, `openJar`, steps, platform differences, keyboard maps, `Run` and retries.
- [Running tests](docs/running.md): `thumbjar run`, `thumbjar serve`, device selection, whole-run retries and `out/` artifacts (`verdict.json`).
- [iOS Simulator](docs/ios.md): iOS simulator tips, focus fallback and the device session tests read.
- [CI on GitHub Actions](docs/ci.md): Android and iOS workflow jobs, step timeouts, time budgets and flakes.

## License

MIT
