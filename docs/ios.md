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

`thumbjar run tests/ios/ja-JP.test.ts` enables the keyboards, turns the keyboard's click sounds off, boots the simulator, serves the page and runs the file, as it does on Android, and needs none of the steps above. Once the simulator is up it reads the keyboard list back, and fails the run naming the list it found when iOS has rewritten it, since a test would then be typing on keyboards the run did not set up. It uses the simulator `THUMBJAR_IOS_UDID` names, else one named `thumbjar`. To run Vitest yourself instead, serve the page's directory with `thumbjar serve` and run `npx vitest run --project ios-ja-JP`; the simulator opens the host's `localhost` directly, so no port forwarding is needed.

## thumbjar setup ios

```sh
npx thumbjar setup ios
```

Prepares the Mac. It first checks for what it cannot install, a full Xcode, a working `xcrun simctl`, an installed iOS runtime and the `webdriverio` peer dependency, and lists everything missing with the command that installs it. Then it creates `thumbjar`, a simulator on the newest plain iPhone the newest installed runtime supports, and installs Appium 4.0.0 and the XCUITest driver 13.1.3 into `~/.thumbjar/appium`, leaving your own `~/.appium` untouched. Anything already in place prints `✓` and is left as it is, so a second run changes nothing.

A simulator named `thumbjar` that cannot boot, because its runtime is gone, or that is not an iPhone, stops setup with its UDID and the `xcrun simctl delete` that removes it. Setup deletes no simulator itself, since yours may hold data you want.

Setup boots nothing and enables no keyboard. `thumbjar run` does both, and starts that Appium when nothing answers on port 4723. To run Vitest yourself instead, boot the simulator, enable the keyboard as above and start Appium, with `APPIUM_HOME` pointing it at the driver setup installed for it.

```sh
xcrun simctl boot thumbjar
APPIUM_HOME=~/.thumbjar/appium/home ~/.thumbjar/appium/node_modules/.bin/appium
```

## What it supports

Before the first test, the global setup maps the simulator's keyboard. It opens Safari on a page of its own, switches to the project's keyboard (Romaji for `ja-JP`, English for `en-US`), taps the keys on each of its pages (letters, capitals, numbers and symbols) and records what each key types. Space is not recorded: its label changes with the keyboard state, so it is read when a test types a space. The map is cached in `~/.thumbjar`, one file per simulator runtime, keyboard and layout, so later runs on the same runtime skip the walk. Each run also writes it to `out/thumbjar-keys.json`.

The iOS backend drives `.keys` with lowercase `a` to `z`, committed with `.space()` or a required Japanese candidate with `.pick`. On Japanese, Space converts the word without committing it, so `.space()` taps Return after it when the page still reports an open composition, and taps no Return when Space already committed the word. A missing candidate fails the step.

`.type(text)` types any character the map has a key for, in the case it is given, switching to the number and symbol pages as needed, and taps no Space or candidate after it. For example, `.type('Hello, World!')` on English. If the map has no key for a character, the call fails before Safari opens with `The iOS keyboard has no key for "😀" on any page thumbjar can see.` On English the space key types `' '`. On Japanese it types `' '` while it reads 空白 and `'\u3000'` (a full-width space) while it reads 全角空白, after committing any open composition with Return when the page still reports one. A space the key can't type at that moment fails the step, naming the character and the key's label. If the keyboard no longer matches the map, because it shows a page the map doesn't have or a key types something other than what the map says, the step fails with “Key map out of date” and the cached map is deleted, so the next run walks the keyboard again.

Page steps run as on Android (see [cases.md](cases.md#page-steps)). The driver starts the action in Safari's page over WebDriver and waits up to 10 seconds for it to settle. An unknown action or a handler that throws is a page exception.

Enter steps tap the keyboard's Return key, wait 1.5 seconds as on Android, and record what the page did: its text, selection, focus, state and events. The step doesn't require any particular event, so a field or editor that ignores or prevents Return still passes the step, and the case's assertions decide whether the result is right. Backspace steps tap the keyboard's Delete key `times` times, once by default, and record the page the same way.

These skip the whole test before a session opens.

- `.keys` without `.space()` or `.pick`.
- `.pick` on English.
- `.keys` with anything other than lowercase `a` to `z`.
- `.type` with letters on Japanese, as on Android: pass the romaji to `.keys`.

Autocorrect and predictive text are on, as on a person's phone, so Space can replace a misspelled word, for example `teh` with `The` at the start of a field. A test fails before it types if the simulator doesn't turn them on.

A simulator nobody has used yet shows one-time tips over the keyboard, from iOS and from Safari. Safari starts with its tips off, since its tip sits over the page and takes the session's first tap on the field. iOS's keyboard tip is closed before the first key. A step whose keys reach the page as nothing at all fails naming those keys, rather than as a result about your editor further on.

Each run says which tap focused the field in `out/vitest.log`, as `first tap: Safari tip not on screen, focused by the first tap`. The fallback is a tap on the web view's own text view, which the driver sends when the keyboard did not come up on the first.

There are no driver or transport retries on iOS. The test timeout is 1500 seconds, which leaves room for the first WebDriverAgent launch: the first session on a machine builds and installs WebDriverAgent, which takes several minutes.

## Artifacts

Each call writes `<test name>.json` with the options, step records and result, `<test name>.xml` with the native view hierarchy and `<test name>.png` with a screenshot, in its own directory under `out/<project name>/`, as on Android. See [running.md](running.md#artifacts).
