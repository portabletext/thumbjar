# iOS Simulator

`deviceProject({device: 'ios'})` runs the same `runOnDevice` calls in Mobile Safari on the iOS Simulator. The page and `recordInput` need no changes.

```ts
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      deviceProject({
        device: 'ios',
        keyboard: 'ja',
        page: 'dist/editor.html',
        include: ['tests/ios/*.test.ts'],
      }),
    ],
  },
})
```

## Requirements

- macOS with Xcode and a booted iOS Simulator.
- The optional `webdriverio` peer dependency: `npm install --save-dev webdriverio`.
- An Appium server with the XCUITest driver, listening on `127.0.0.1:4723`.
- For `keyboard: 'ja'`, the Japanese Romaji (QWERTY) keyboard enabled in the simulator.

To enable the Japanese keyboard, run this with the simulator's UDID from `xcrun simctl list devices booted`, then shut the simulator down and boot it again. Or add it in the simulator's Settings > General > Keyboard > Keyboards > Add New Keyboard > Japanese > Romaji.

```sh
xcrun simctl spawn "$UDID" defaults write -g AppleKeyboards -array 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic' 'en_US@sw=QWERTY;hw=Automatic'
xcrun simctl shutdown "$UDID"
xcrun simctl boot "$UDID"
```

The `UDID` and `IOS_VERSION` environment variables select the simulator and are passed to Appium as `appium:udid` and `appium:platformVersion`. thumbjar reads the simulator's runtime and enabled keyboards from its files under `~/Library/Developer/CoreSimulator/Devices/$UDID` with `plutil`.

The simulator opens the host's `localhost` directly, so serve the page's directory with `thumbjar serve` and no port forwarding is needed, then run `npx vitest run --project ios-ja`. `thumbjar run` is Android only: it fails before any device work when the file is in an iOS project.

Install Xcode, the simulator and Appium yourself; `thumbjar setup` and the workflow in [ci.md](ci.md) are for Android.

## What it supports

Before the first test, the global setup maps the simulator's keyboard. It opens Safari on a page of its own, switches to the project's keyboard (Romaji for `ja`, English for `en`), taps every key on each of its pages and records what each key types. The map is cached in `~/.thumbjar`, one file per simulator runtime, keyboard and layout, so later runs on the same runtime skip the walk. Each run also writes it to `out/thumbjar-keys.json`.

Each test switches to the same keyboard by tapping the globe key until the keys on screen show it, at most once per keyboard enabled in the simulator. The test fails if the keyboard never shows.

Compose steps with `letters` tap lowercase `a` to `z`, committed with Space or a required Japanese candidate. On Japanese, a Space commit taps Space and then Return. A missing candidate fails the step.

Compose steps with `text` type any character the map has a key for, in the case it is given, switching to the number and symbol pages as needed. For example, `text: 'Hello, World!'` on English. The step then commits with Space, or leaves the text as it is with `commit: 'none'`. If the map has no key for a character, the call fails before Safari opens with `The iOS keyboard has no key for "😀" on any page thumbjar can see.` If a key types something other than what the map says, the step fails with “key map out of date” and the cached map is deleted, so the next run walks the keyboard again.

Page steps run as on Android (see [cases.md](cases.md#page-steps)). The driver starts the action in Safari's page over WebDriver and waits up to 10 seconds for it to settle. An unknown action or a handler that throws is a page exception.

Enter steps tap the keyboard's Return key, wait 1.5 seconds as on Android, and record what the page did: its text, selection, focus, state and events. The step doesn't require any particular event, so a field or editor that ignores or prevents Return still passes the step, and the case's assertions decide whether the result is right. Backspace steps tap the keyboard's Delete key `times` times, once by default, and record the page the same way.

These skip the whole test before a session opens.

- `commit: 'none'` with `letters`.
- Candidates on English, and candidates after `text`.
- Letters other than lowercase `a` to `z`.
- Letters in `text` on Japanese, as on Android: pass the romaji as `letters`.

Autocorrect and predictive text are on, as on a person's phone, so Space can replace a misspelled word, for example `teh` with `The` at the start of a field. A test fails before it types if the simulator doesn't turn them on.

Each call makes one attempt. There are no driver retries on iOS. The test timeout is 1200 seconds, which covers the first WebDriverAgent launch.

## Artifacts

Each call writes `<name>.json` with the options, step records and result, `<name>.xml` with the native view hierarchy and `<name>.png` with a screenshot, under the project's `outDir`.
