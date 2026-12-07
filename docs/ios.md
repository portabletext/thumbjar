# iOS Simulator

`jarProject({device: 'ios'})` runs the same `jar(context)` chains in Mobile Safari on the iOS Simulator. The page and `connectJar` need no changes.

```ts
import {jarProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      jarProject({
        device: 'ios',
        keyboard: 'ja-JP',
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
- For `keyboard: 'ja-JP'`, the Japanese Romaji (QWERTY) keyboard enabled in the simulator.

Set `keyboard` to `en-US` for English or `ja-JP` for Japanese.

To enable the Japanese keyboard, set `THUMBJAR_IOS_UDID` to the simulator's UDID from `xcrun simctl list devices booted` and run this, then shut the simulator down and boot it again. Or add it in the simulator's Settings > General > Keyboard > Keyboards > Add New Keyboard > Japanese > Romaji.

```sh
xcrun simctl spawn "$THUMBJAR_IOS_UDID" defaults write -g AppleKeyboards -array 'ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic' 'en_US@sw=QWERTY;hw=Automatic'
xcrun simctl shutdown "$THUMBJAR_IOS_UDID"
xcrun simctl boot "$THUMBJAR_IOS_UDID"
```

The `THUMBJAR_IOS_UDID` and `THUMBJAR_IOS_VERSION` environment variables select the simulator and are passed to Appium as `appium:udid` and `appium:platformVersion`. thumbjar reads the simulator's runtime and enabled keyboards from its files under `~/Library/Developer/CoreSimulator/Devices/$THUMBJAR_IOS_UDID` with `plutil`.

The simulator opens the host's `localhost` directly, so serve the page's directory with `thumbjar serve` and no port forwarding is needed, then run `npx vitest run --project ios-ja-JP`. `thumbjar run` is Android only: it fails before any device work when the file is in an iOS project.

## thumbjar setup ios

```sh
npx thumbjar setup ios
```

Prepares the Mac. It first checks for what it cannot install, a full Xcode, a working `xcrun simctl`, an installed iOS runtime and the `webdriverio` peer dependency, and lists everything missing with the command that installs it. Then it creates `thumbjar`, a simulator on the newest plain iPhone the newest installed runtime supports, and installs Appium 4.0.0 and the XCUITest driver 13.1.3 into `~/.thumbjar/appium`, leaving your own `~/.appium` untouched. Anything already in place prints `✓` and is left as it is, so a second run changes nothing.

A simulator named `thumbjar` that cannot boot, because its runtime is gone, or that is not an iPhone, stops setup with its UDID and the `xcrun simctl delete` that removes it. Setup deletes no simulator itself, since yours may hold data you want.

Boot the simulator and start that Appium yourself, each in its own terminal. `APPIUM_HOME` points Appium at the driver setup installed for it.

```sh
xcrun simctl boot thumbjar
APPIUM_HOME=~/.thumbjar/appium/home ~/.thumbjar/appium/node_modules/.bin/appium
```

Setup enables no keyboard, so a `ja-JP` project still needs the Romaji keyboard above. The workflow in [ci.md](ci.md) is for Android.

## What it supports

Before the first test, the global setup maps the simulator's keyboard. It opens Safari on a page of its own, switches to the project's keyboard (Romaji for `ja-JP`, English for `en-US`), taps the keys on each of its pages (letters, capitals, numbers and symbols) and records what each key types. Space is not recorded: its label changes with the keyboard state, so it is read when a test types a space. The map is cached in `~/.thumbjar`, one file per simulator runtime, keyboard and layout, so later runs on the same runtime skip the walk. Each run also writes it to `out/thumbjar-keys.json`.

Each test switches to the same keyboard by tapping the globe key until the keys on screen show it, at most once per keyboard enabled in the simulator. The test fails if the keyboard never shows.

`.keys` taps lowercase `a` to `z`, committed with `.space()` or a required Japanese candidate with `.pick`. On Japanese, `.space()` taps Space and then Return. A missing candidate fails the step.

`.type(text)` types any character the map has a key for, in the case it is given, switching to the number and symbol pages as needed, and taps no Space or candidate after it. For example, `.type('Hello, World!')` on English. If the map has no key for a character, the call fails before Safari opens with `The iOS keyboard has no key for "😀" on any page thumbjar can see.` On English the space key types `' '`. On Japanese it types `' '` while it reads 空白 and `'\u3000'` (a full-width space) while it reads 全角空白, after committing any open composition with 確定. A space the key can't type at that moment fails the step, naming the character and the key's label. If the keyboard no longer matches the map, because it shows a page the map doesn't have or a key types something other than what the map says, the step fails with “Key map out of date” and the cached map is deleted, so the next run walks the keyboard again.

Page steps run as on Android (see [cases.md](cases.md#page-steps)). The driver starts the action in Safari's page over WebDriver and waits up to 10 seconds for it to settle. An unknown action or a handler that throws is a page exception.

Enter steps tap the keyboard's Return key, wait 1.5 seconds as on Android, and record what the page did: its text, selection, focus, state and events. The step doesn't require any particular event, so a field or editor that ignores or prevents Return still passes the step, and the case's assertions decide whether the result is right. Backspace steps tap the keyboard's Delete key `times` times, once by default, and record the page the same way.

These skip the whole test before a session opens.

- `.keys` without `.space()` or `.pick`.
- `.pick` on English.
- `.keys` with anything other than lowercase `a` to `z`.
- `.type` with letters on Japanese, as on Android: pass the romaji to `.keys`.

Autocorrect and predictive text are on, as on a person's phone, so Space can replace a misspelled word, for example `teh` with `The` at the start of a field. A test fails before it types if the simulator doesn't turn them on.

There are no driver or transport retries on iOS. The test timeout is 1500 seconds, which leaves room for the first WebDriverAgent launch: the first session on a machine builds and installs WebDriverAgent, which takes several minutes.

## Artifacts

Each call writes `<test name>.json` with the options, step records and result, `<test name>.xml` with the native view hierarchy and `<test name>.png` with a screenshot, in its own directory under `out/<project name>/`, as on Android. See [running.md](running.md#artifacts).
