<img src="assets/logo.png" alt="thumbjar: a thumb in a jar" width="96">

# thumbjar

> Nothing is simulated except the finger.

Test rich text editors against a real Android or iOS keyboard.

Write a Vitest test that types on a real phone keyboard into your page and get back what your editor ended up with. thumbjar taps Gboard keys in an Android emulator, or the iOS keyboard in the iOS Simulator, and returns the text, the selection and every input and composition event to your test.

Rich text editors break on mobile keyboards in ways desktop tests never see. Gboard composes words, offers conversion candidates and reacts when the page changes the DOM in the middle of a composition. Synthetic events from Playwright or jsdom don't do any of that. thumbjar lets you catch those bugs in a test instead of by hand.

## How it works

![On your machine, a Vitest test calls runOnDevice. The driver finds each Gboard key in the emulator's accessibility tree and has uiautomator2 tap its centre. Gboard sends input and composition events to Chrome, where your page calls recordInput. After each step the driver reads the page over the Chrome DevTools Protocol.](assets/architecture.svg)

## Install

```sh
npm install --save-dev thumbjar vitest
```

You need Node 24 or later, the Android SDK with `adb` and `emulator`, and an API 36 Play Store emulator with Chrome and Gboard. On macOS arm64 or Linux x86_64, `npx thumbjar setup` installs the emulator and image and creates `thumbjar`, the Android Virtual Device (AVD) that `thumbjar run` boots. See [docs/host.md](docs/host.md) for host setup.

## A first test

In the page under test, record what happens in the field. Bundle this into the page you serve.

```ts
import {recordInput} from 'thumbjar/page'

const field = document.querySelector<HTMLElement>('[contenteditable]')!

recordInput({field, getText: () => field.textContent})
```

Add a device project to your Vitest config.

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

Write a test in `tests/ja.test.ts`.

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

Build the page into `dist`, then run the file. `thumbjar run` finds the device project in `vitest.config.ts` that includes the file, serves the directory of its page, here `dist`, prepares the device for its keyboard and runs the file. When no device is running it boots the `thumbjar` AVD and closes it afterwards. `npx thumbjar setup` creates it, see [docs/host.md](docs/host.md).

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
