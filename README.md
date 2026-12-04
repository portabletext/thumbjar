<img src="assets/logo.png" alt="thumbjar: a thumb in a jar" width="96">

# thumbjar

> Nothing is simulated except the finger.

Test rich text editors against a real Android or iOS keyboard.

Write a Vitest test that types on a real phone keyboard into your page and get back what your editor ended up with. thumbjar taps Gboard keys in an Android emulator, or the iOS keyboard in the iOS Simulator, and returns the text, the selection and every input and composition event to your test.

Rich text editors break on mobile keyboards in ways desktop tests never see. Gboard composes words, offers conversion candidates and reacts when the page changes the DOM in the middle of a composition. Synthetic events from Playwright or jsdom don't do any of that. thumbjar lets you catch those bugs in a test instead of by hand.

## How it works

![On your machine, a Vitest test calls runOnDevice, which drives one of two devices. In an Android emulator, uiautomator2 finds each Gboard key in the accessibility tree and taps its centre; Gboard sends input and composition events to your page in Chrome, where recordInput records them, and the driver reads the page over the Chrome DevTools Protocol after each step. For the iOS Simulator, the test talks to an Appium XCUITest server on your machine at 127.0.0.1:4723, which drives WebDriverAgent inside the simulator; WebDriverAgent taps each key of the iOS keyboard by its name, the keyboard sends the events to your page in Safari, and the driver reads the page over WebDriver.](assets/architecture.svg)

Your test, your page and `recordInput` are the same on both devices. The Vitest project you add in [A first test](#a-first-test) picks the device.

## Install

```sh
npm install --save-dev thumbjar vitest
```

You need Node 24 or later, and then the tools for the device you test on.

### Android

You need the Android SDK with `adb` and `emulator`, and an API 36 Play Store emulator with Chrome and Gboard. On macOS arm64 or Linux x86_64, `npx thumbjar setup` installs the emulator and image and creates `thumbjar`, the Android Virtual Device (AVD) that `thumbjar run` boots. See [docs/host.md](docs/host.md) for host setup.

### iOS

You need macOS with Xcode and a booted iOS Simulator, the optional `webdriverio` peer dependency and an Appium server with the XCUITest driver listening on `127.0.0.1:4723`. The Japanese example below also needs the [Japanese Romaji keyboard](docs/ios.md#requirements) enabled in the simulator. Install Xcode, the simulator and Appium yourself; `thumbjar setup` is for Android only. See [docs/ios.md](docs/ios.md#requirements).

```sh
npm install --save-dev webdriverio
```

## A first test

In the page under test, record what happens in the field. Bundle this into the page you serve.

```ts
import {recordInput} from 'thumbjar/page'

const field = document.querySelector<HTMLElement>('[contenteditable]')!

recordInput({field, getText: () => field.textContent})
```

Add a device project to your Vitest config. This one types on Gboard in the Android emulator.

```ts
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      deviceProject({
        keyboard: 'ja',
        page: 'dist/editor.html',
        include: ['tests/*.test.ts'],
      }),
    ],
  },
})
```

To type on the iOS keyboard in the iOS Simulator, add a second project with `device: 'ios'` next to the Android one. It is named `ios-ja`. Each test file belongs to one device project, so iOS tests live in their own folder.

```ts
deviceProject({
  device: 'ios',
  keyboard: 'ja',
  page: 'dist/editor.html',
  include: ['tests/ios/*.test.ts'],
})
```

Write a test in `tests/ja.test.ts`, or `tests/ios/ja.test.ts` for iOS.

```ts
import {runOnDevice} from 'thumbjar'
import {expect, test} from 'vitest'

test('kyou converts to 今日', async (context) => {
  const run = await runOnDevice(context, {
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
  })

  expect(run.text).toEqual('今日')
})
```

Build the page into `dist`, then run the file.

### Run on Android

`thumbjar run` finds the device project in `vitest.config.ts` that includes the file, serves the directory of its page, here `dist`, prepares the device for its keyboard and runs the file. When no device is running it boots the `thumbjar` AVD and closes it afterwards. `npx thumbjar setup` creates it, see [docs/host.md](docs/host.md).

```sh
npx thumbjar run tests/ja.test.ts
```

In GitHub Actions, run the same commands as steps. See [docs/ci.md](docs/ci.md).

```yaml
- run: npx thumbjar setup --with-kvm
- run: npx thumbjar run tests/ja.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar, path: out/}
```

### Run on iOS

`thumbjar run` is for Android. On iOS, boot the simulator and start Appium, then serve the page's directory in one terminal and run the iOS project with Vitest in another. `thumbjar serve` uses port 8765, where the tests look for the page.

```sh
npx thumbjar serve dist
npx vitest run --project ios-ja
```

On iOS, a test can type lowercase letters, pick a Japanese candidate, press Return or Delete and run page actions. A test that does anything else is skipped, and a call that fails is not retried. See [What it supports](docs/ios.md#what-it-supports).

## Agent skill

For coding agents that write and run thumbjar tests in your project, install the thumbjar skill:

```sh
npx skills add portabletext/thumbjar
```

## Docs

- [Setting up the page](docs/page.md): `recordInput`, the field and what gets recorded.
- [Configuring Vitest](docs/vitest.md): `deviceProject`, global setup, the setup file and `runSuite`.
- [Writing cases](docs/cases.md): `runOnDevice`, steps, `Run` and `StepRecord`, retries.
- [Running tests](docs/running.md): the `thumbjar` command and the artifacts it writes.
- [CI on GitHub Actions](docs/ci.md): the setup, run and upload steps, KVM, the pinned emulator, the retry, time budgets and flakes.
- [iOS Simulator](docs/ios.md): the Appium backend and what it supports.
- [Host setup](docs/host.md): `thumbjar setup`, KVM on Linux, macOS and the emulator image.

## License

MIT
