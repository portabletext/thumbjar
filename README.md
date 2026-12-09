<img src="assets/logo.svg" alt="thumbjar logo: a fingerprint shaped like a jar" width="96">

# thumbjar

> Nothing is simulated except the finger.

Test rich text editors against a real Android or iOS keyboard.

Write a Vitest test that types on a real phone keyboard into your page and get back what your editor ended up with. thumbjar taps Gboard keys in an Android emulator, or the iOS keyboard in the iOS Simulator, and returns the text, the selection and every input and composition event to your test.

Rich text editors break on mobile keyboards in ways desktop tests never see. Gboard composes words, offers conversion candidates and reacts when the page changes the DOM in the middle of a composition. Synthetic events from Playwright or jsdom don't do any of that. thumbjar lets you catch those bugs in a test instead of by hand.

## How it works

![A Vitest test on your machine starts a jar(context) chain. On Android, it taps Gboard keys through uiautomator2 and reads the page in Chrome over the Chrome DevTools Protocol. On iOS, it goes through an Appium XCUITest server on your machine, which taps the iOS keyboard through WebDriverAgent and reads the page in Safari over WebDriver.](assets/architecture.svg)

Your test, your page and `connectJar` are the same on both devices. The Vitest project you add in [A first test](#a-first-test) picks the device.

## Install

```sh
npm install --save-dev thumbjar vitest
```

You need Node 24 or later, and then the tools for the device you test on.

### Android

You need the Android SDK with `adb` and `emulator`, and an API 36 Play Store emulator with Chrome and Gboard. On macOS arm64 or Linux x86_64, `npx thumbjar setup android` installs the emulator and image and creates `thumbjar`, the Android Virtual Device (AVD) that `thumbjar run` boots. See [docs/host.md](docs/host.md) for host setup.

### iOS

You need macOS with Xcode and a booted iOS Simulator, the optional `webdriverio` peer dependency and an Appium server with the XCUITest driver listening on `127.0.0.1:4723`. The Japanese example below also needs the [Japanese Romaji keyboard](docs/ios.md#requirements) enabled in the simulator. `npx thumbjar setup ios` creates the `thumbjar` simulator and installs Appium and the XCUITest driver. See [docs/ios.md](docs/ios.md#requirements).

```sh
npm install --save-dev webdriverio
```

## A first test

In the page under test, connect the field to the jar. Bundle this into the page you serve.

```ts
import {connectJar} from 'thumbjar/page'

const field = document.querySelector<HTMLElement>('[contenteditable]')!

connectJar({field, getText: () => field.textContent})
```

Add a device project to your Vitest config. This one types on Gboard in the Android emulator.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        keyboard: 'ja-JP',
        page: 'dist/editor.html',
        include: ['tests/*.test.ts'],
      }),
    ],
  },
})
```

### Choose a Gboard language

Use any language Gboard offers by its regional BCP-47 tag. For example, set `keyboard: 'ru-RU'` and use `jar(context).thumb.type('Привет, мир! 123').run()` to type in Russian. To pick a specific layout, set `layout` to its name in Gboard settings, for example `layout: 'Русский'`. Japanese uses the romaji QWERTY layout, and other Japanese layouts are not supported.

To type on the iOS keyboard in the iOS Simulator, add a second project with `device: 'ios'` next to the Android one. It is named `ios-ja-JP`. Each test file belongs to one device project, so iOS tests live in their own folder.

```ts
jarProject({
  device: 'ios',
  keyboard: 'ja-JP',
  page: 'dist/editor.html',
  include: ['tests/ios/*.test.ts'],
})
```

Write a test in `tests/ja-JP.test.ts`, or `tests/ios/ja-JP.test.ts` for iOS.

```ts
import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('kyou converts to 今日', async (context) => {
  const run = await jar(context).thumb.keys('kyou').pick('今日').run()

  expect(run.text).toEqual('今日')
})
```

Build the page into `dist`, then run the file.

### Run on Android

`thumbjar run` finds the device project in `vitest.config.ts` that includes the file, serves the directory of its page, here `dist`, prepares the device for its keyboard and runs the file. When no device is running it boots the `thumbjar` AVD and closes it afterwards. `npx thumbjar setup android` creates it, see [docs/host.md](docs/host.md).

```sh
npx thumbjar run tests/ja-JP.test.ts
```

In GitHub Actions, run the same commands as steps on `ubuntu-latest`. See [docs/ci.md](docs/ci.md).

```yaml
- run: npx thumbjar setup android --with-kvm
- run: npx thumbjar run tests/ja-JP.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar, path: out/}
```

On a `macos-15` runner, the iOS steps are the same three, after choosing the Xcode to build the Simulator and WebDriverAgent against. See [docs/ci.md](docs/ci.md#ios).

```yaml
- run: sudo xcode-select -s /Applications/Xcode_16.4.app/Contents/Developer
- run: npx thumbjar setup ios
- run: npx thumbjar run tests/ios/ja-JP.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar-ios, path: out/}
```

### Run on iOS

`thumbjar run` runs a file in an iOS project the same way: it enables the keyboard, boots the `thumbjar` simulator, starts Appium and runs the file. `npx thumbjar setup ios` creates the simulator and installs Appium, see [docs/ios.md](docs/ios.md).

```sh
npx thumbjar setup ios
npx thumbjar run tests/ios/ja-JP.test.ts
```

On iOS, a test can type lowercase letters, pick a Japanese candidate, press Return or Delete and run page actions. A test that does anything else is skipped, and a call that fails is not retried. See [What it supports](docs/ios.md#what-it-supports).

## Agent skill

For coding agents that write and run thumbjar tests in your project, install the thumbjar skill:

```sh
npx skills add portabletext/thumbjar
```

## Docs

- [Setting up the page](docs/page.md): `connectJar`, the field and what gets recorded.
- [Configuring Vitest](docs/vitest.md): `jarProject`, global setup, the setup file and testing that a test fails.
- [Writing cases](docs/cases.md): `jar(context)`, steps, `Run`, retries.
- [Running tests](docs/running.md): the `thumbjar` command and the artifacts it writes.
- [CI on GitHub Actions](docs/ci.md): the setup, run and upload steps on both platforms, KVM, the pinned emulator, the retry, time budgets and flakes.
- [iOS Simulator](docs/ios.md): the Appium backend and what it supports.
- [Host setup](docs/host.md): `thumbjar setup android`, KVM on Linux, macOS and the emulator image.

## License

MIT
