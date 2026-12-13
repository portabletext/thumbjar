# iOS Simulator

`jarProject({device: 'ios'})` runs the same `jar(context)` chains in Mobile Safari on the iOS Simulator through an Appium XCUITest server. Your page and `connectJar` need no changes.

- **Host setup (`thumbjar setup ios`):** see [host.md](host.md#ios).
- **Vitest project options (`en-US`, `ja-JP`, timeouts):** see [vitest.md](vitest.md#options).
- **Step support, key maps and platform differences:** see [cases.md](cases.md#platform-differences).
- **Running tests, device selection, retries and artifacts:** see [running.md](running.md).
- **CI on GitHub Actions (`macos-15`):** see [ci.md](ci.md).

## Quick start

```sh
npm install --save-dev webdriverio
npx thumbjar setup ios
npx thumbjar run tests/ios/ja-JP.test.ts
```

`thumbjar setup ios` creates the `thumbjar` simulator and installs Appium 4.0.0 and the XCUITest driver 13.1.3 into `~/.thumbjar/appium`. `thumbjar run` writes the project's keyboard preferences, silences key clicks, boots the simulator, disables the hardware keyboard, opens `Simulator.app`, starts Appium if nothing already answers on `127.0.0.1:4723`, serves your page and runs the test file. If you already run your own Appium XCUITest server on `127.0.0.1:4723`, `thumbjar run` uses it and leaves it running afterwards.

## Simulator behaviour and tips

- **Autocorrect and predictive text:** WebDriverAgent turns both off by default, so every session enables `keyboardAutocorrection` and `keyboardPrediction` to match a real phone (for example, `teh` + Space can autocorrect to `The`). A test fails before typing if WebDriverAgent does not apply them.
- **One-time tips:** a fresh simulator shows one-time tips from Safari and iOS over the page and keyboard. Safari is launched with `-com.apple.TipKit.HideAllTips 1` so Safari's popover does not intercept the first tap on the field, and iOS's keyboard tip is dismissed before the first key.
- **First tap and fallback:** each run logs how the field was focused to `out/vitest.log`, for example `first tap: Safari tip not on screen, focused by the first tap`. If the keyboard does not appear after the first tap, the driver sends a fallback tap to the web view's text view. A step whose keys produce no page input fails naming those keys.
- **Keyboard list check:** after boot, `thumbjar run` reads `AppleKeyboards` from the simulator's `.GlobalPreferences.plist` via `plutil` and records it in `out/sim.txt`. If iOS turned on multilingual typing or changed the enabled keyboards (other than adding `emoji`), preparation fails naming the list found instead of typing on the wrong keyboard.
- **First WebDriverAgent build:** the first session on a machine builds and installs WebDriverAgent with Xcode, which can take several minutes. The 1500-second iOS test timeout covers a 900-second WDA launch, 300 seconds of session setup and 300 seconds of test work.

## Running Vitest directly without `thumbjar run`

When you want to run `npx vitest run --project ios-ja-JP` yourself instead of `thumbjar run`:

1. Set up the simulator's keyboards and boot it (or reuse a simulator already booted and prepared by `thumbjar run`). Note that iOS overwrites preference plists on shutdown, so manual plist writes must happen while the simulator is shut down; for `ja-JP`, add Japanese > Romaji in Settings > General > Keyboard > Keyboards > Add New Keyboard (or let `thumbjar run` seed it once).
2. Set `THUMBJAR_IOS_UDID` to the booted simulator's UDID from `xcrun simctl list devices booted` (and optionally `THUMBJAR_IOS_VERSION` to its iOS version).
3. Start Appium on `127.0.0.1:4723`, pointing `APPIUM_HOME` at the driver `thumbjar setup ios` installed (or run your own Appium XCUITest server on port 4723):

```sh
APPIUM_HOME=~/.thumbjar/appium/home ~/.thumbjar/appium/node_modules/.bin/appium
```

4. Serve your page directory with `npx thumbjar serve dist` (the simulator reaches the host's `localhost` directly; no port forwarding is needed) and run `npx vitest run --project ios-ja-JP`.

`.type(text)` needs `out/thumbjar-keys.json` to hold a map for the keyboard you are running, which a `thumbjar run` on that simulator for that keyboard writes while it prepares it. Global setup reads that one file and nothing else: a run for another keyboard replaces it, and clearing `out/` removes it, so the `~/.thumbjar` cache a past run filled is not read here and does not stand in for it.
Without a matching map, a test whose chain holds a `.type` step is skipped whole, before any of its steps drive the device; tests whose chains hold no `.type` step run as usual.
