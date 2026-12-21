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
npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html \
  -- vitest run tests/ios/ja-JP.test.ts
```

`thumbjar setup ios` creates the `thumbjar` simulator and installs Appium 4.0.0 and the XCUITest driver 13.1.3 into `~/.thumbjar/appium`. It downloads and checks Appium's prebuilt WebDriverAgent (WDA) for the simulator. If the download or check fails, setup stops. Fix the reported problem and rerun `thumbjar setup ios`.

`thumbjar run` serves your page and waits for it to answer, then writes the keyboard preferences for `--keyboard`, silences key clicks, boots the simulator, disables the hardware keyboard, opens `Simulator.app`, starts Appium if nothing already answers on `127.0.0.1:4723` and runs your command. If you already run your own Appium XCUITest server on `127.0.0.1:4723`, `thumbjar run` uses it without requesting a prebuilt runner and leaves it running afterwards.

## Phone or tablet

The iOS-only `form` option defaults to `'phone'` (the `thumbjar` iPhone, `en-US` or `ja-JP`). For an iPad Pro 11-inch, use portrait orientation (a landscape simulator is refused) and `en-US`. Other iPads and other tablet keyboards are refused. Add this project to your Vitest config:

```ts
jarProject({
  device: 'ios',
  form: 'tablet',
  keyboard: 'en-US',
  include: ['tests/ios/*.test.ts'],
})
```

```sh
npx thumbjar setup ios --tablet
npx thumbjar run --device ios --form tablet --keyboard en-US --page dist/index.html \
  -- vitest run --project ios-tablet-en-US
```

Setup keeps the iPhone and adds `thumbjar-tablet`. Run one simulator at a time. To use your own, set `THUMBJAR_IOS_UDID` to a simulator of the requested form. The check uses the device type, not the simulator name or Safari user agent. `jarTarget()` returns the project form; the verdict's `ranOn.model` gives the exact model, for example `iPad Pro 11-inch (M4)`.

## Simulator behaviour and tips

- **Autocorrect and predictive text:** WebDriverAgent turns both off by default, so every session enables `keyboardAutocorrection` and `keyboardPrediction` to match a real phone (for example, `teh` + Space can autocorrect to `The`). A test fails before typing if WebDriverAgent does not apply them.
- **One-time tips:** a fresh simulator shows one-time tips from Safari and iOS over the page and keyboard. Safari's sits over the page and swallows the first tap on the field, so the session's first keys reach nothing; iOS's sits over the keyboard. `thumbjar run` turns Safari's tips off on the simulator before it starts Appium, and every session closes iOS's keyboard tip before the first key, so there is nothing to do for either.
- **Safari's fraud warning:** thumbjar leaves Safari's fraudulent-website warning setting as the simulator has it. On a fresh simulator the warning is on, as on a phone, so a page on a public host that Safari's Safe Browsing lists flag (phishing, malware or unwanted software) shows Safari's warning page instead of your page. thumbjar 2.3.0 and earlier turned the warning off on every session, and a simulator they ran on keeps it off, since nothing turns it back on.
- **Driver retries:** on iOS a `.run()` call makes one attempt and never retries, where Android retries eligible driver faults once (see [cases.md](cases.md#platform-differences)). A whole-run retry on a fresh simulator is a separate thing, and `thumbjar run` does start one when no Safari session opened (see [running.md](running.md#the-retry)).
- **First tap and fallback:** each run logs how the field was focused to `out/vitest.log`, where your command's output goes, for example `first tap: Safari tip not on screen, focused by the first tap`. If the keyboard does not appear after the first tap, the driver sends a fallback tap to the web view's text view. A step whose keys produce no page input fails naming those keys.
- **Keyboard list check:** `en-US` enables English (`en_US`) and emoji. `ja-JP` enables Romaji, Kana, English (`en_JP`) and emoji, in that order. After boot, `thumbjar run` reads `AppleKeyboards` from the simulator's `.GlobalPreferences.plist` via `plutil` and records it in `out/sim.txt`. If iOS turned on multilingual typing or changed the enabled keyboards, preparation fails naming the list found instead of typing on the wrong keyboard.
- **Reused simulator:** a simulator that is already booted and was seeded by an earlier run (its keyboards settled for `--keyboard`, `keyboard-audio` `false`) is used as it is, without a shutdown or boot. A run closes a simulator it booted itself, so two plain runs in a row don't reuse one. Preparation still runs on it: it rereads the keyboards, writes `out/sim.txt` and stops a Safari already running on it so its tips stay hidden.
- **Failed device preparation:** when the simulator's preparation fails (keyboard settings, Appium, the key-map walk), `thumbjar run` captures `out/prep-failure.png`, `out/prep-processes.txt` and `out/prep-log.ndjson` from the simulator before closing it. The three captures start together and share a 60-second deadline. They are taken after the failure, so they describe the simulator as the failure left it rather than as it was during the attach, but they may still help tell a Safari that never launched from one that never registered with `webinspectord`. What each says depends on the captures succeeding and on what the simulator kept: a process or log event that is absent is not proof the preparation failed for want of it. See [running.md](running.md#run-level-files-out).
- **WebDriverAgent launch:** on iOS 17 or later, the Appium server thumbjar starts installs and launches the prepared runner for each session, so the first session skips the Xcode build. On older runtimes or without a valid matching runner (for example, after an upgrade), the run log says why Appium uses the Xcode build instead. Rerun `thumbjar setup ios` to restore a missing runner. If a prebuilt launch fails, the session fails without retrying with Xcode. See `out/appium.log` for details. The 1500-second iOS test timeout still covers a 900-second WDA launch, 300 seconds of session setup and 300 seconds of test work.
- **Keyboard never appears:** if both waits for the keyboard expire during the key-map walk, `thumbjar run` tries to save `out/ios-key-map-events.json`. It pairs the host's click and wait times with the touch, focus, selection, visibility and viewport events the page reported. A missing report doesn't prove the tap missed the page, and focus alone doesn't mean the keyboard appeared.

## The session your command reads

Your command needs the device `thumbjar run` prepares. It writes the simulator it prepared to `out/thumbjar-session.json`, and a case reads that file for the simulator, the keyboard, the page, the key map and the Appium server it opens Safari through, so it drives the simulator the run prepared whatever the environment names (see [running.md](running.md#the-device-session)). A command started without `thumbjar run` fails every chain with a message saying to start it with `thumbjar run`.

`.type(text)` needs a key map for the keyboard you are running, which `thumbjar run` walks into `out/thumbjar-keys.json` while it prepares the simulator. Without a matching map, a test whose chain holds a `.type` step is skipped whole, before any of its steps drive the device; tests whose chains hold no `.type` step run as usual.
