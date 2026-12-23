# thumbjar

## 2.6.0

### Minor Changes

- [#174](https://github.com/portabletext/thumbjar/pull/174) [`5e7ba12`](https://github.com/portabletext/thumbjar/commit/5e7ba1258a665be9c10b65c3c2445b7982692765) Thanks [@christianhg](https://github.com/christianhg)! - feat: record page events and step boundaries in `*.timeline.jsonl` files

  To compare the field with your editor's model on Android or iOS, pass `timeline: true` to `connectJar` and rebuild the page with the same version of `thumbjar/page` as your driver. Recording is off by default. Pages built before this option was available write no timeline. Recording makes extra synchronous calls to `getText()` and `getState()`, which can affect timing. If a getter throws during sampling or its value exceeds the size limit, the row omits that value and lists its name in `errors`.

  `openJar()` scripts and `jar(context)` tests save `<name>.timeline.jsonl` in the call directory under `out/`, even when the last page action throws. An Android driver retry writes `<name>-retry.timeline.jsonl`. A lost connection can leave an incomplete recording. The file can include typed text, markup and `getState()` data. Check what your CI workflow uploads before enabling it.

- [#168](https://github.com/portabletext/thumbjar/pull/168) [`cf5ba0b`](https://github.com/portabletext/thumbjar/commit/cf5ba0bea876ed8ffedf8f4ee894fc4524b4a235) Thanks [@christianhg](https://github.com/christianhg)! - feat: let a test expect a page step to split the composition

  Use `expectFailure(context, {kind: 'composition-split'})` in `test.fails` when the next letters start a second recorded composition after a page step during an open Android Gboard `ja-JP` reading, without a recorded end for that reading. The call fails without a retry. `expectFailure` also covers `conversion-row-gone` and `page-exception`; `expectConversionRowGone` and `expectPageException` keep working. A skipped test that caught an undeclared page exception is now reported as failed, as the setup gate already fails its file.

### Patch Changes

- [#170](https://github.com/portabletext/thumbjar/pull/170) [`a4b2bfd`](https://github.com/portabletext/thumbjar/commit/a4b2bfd1689aee22c6f40668938faa7f459cd5b8) Thanks [@christianhg](https://github.com/christianhg)! - fix: tap the field where it is on Android without resizing it

  Opening Gboard no longer sets `min-height: 50vh` on your field. For example, typing `ab` into a `textarea` with `height: 30px` and `max-height: 30px` leaves it 30 pixels tall. The tap targets the center of the field instead of landing below it on screens with a bottom inset. iOS still taps the field without resizing it.

  Give the Android field at least one CSS pixel of width and height. A smaller field fails a test call without a retry (`case-mistake`). If the driver cannot locate Chrome's web view, the tap fails as a driver fault. If the field cannot be tapped during the English warm-up or the Japanese dictionary check, `thumbjar run` stops before the tests start.

- [#171](https://github.com/portabletext/thumbjar/pull/171) [`00da5e7`](https://github.com/portabletext/thumbjar/commit/00da5e7f5e0c0320f5f38da61def2ba2627849a8) Thanks [@christianhg](https://github.com/christianhg)! - fix: reload the Japanese dictionary on a device selected with `ANDROID_SERIAL`

  For `ja-JP` runs on a device selected with `ANDROID_SERIAL`, if Japanese is already set up, thumbjar now restarts Gboard and waits for a fresh dictionary load. Previously, preparation could time out if the earlier load had dropped out of the log. If the run adds Japanese, thumbjar still waits for the download without restarting Gboard.

- [#177](https://github.com/portabletext/thumbjar/pull/177) [`88218ac`](https://github.com/portabletext/thumbjar/commit/88218acfe07d1216dfbb42fc4d6a60a49c2df4db) Thanks [@christianhg](https://github.com/christianhg)! - fix: reload Gboard's Japanese dictionary even when your page focuses the editor on startup

  On a reused Android emulator with Japanese already set up, `thumbjar run --keyboard ja-JP` now gets through the Gboard dictionary reload when your page focuses its editor on load. Before, it could stop with `Gboard window did not appear` before any test ran.

  Dictionary reload screenshots in `out/` show a textarea on a thumbjar page instead of your editor. thumbjar still checks on your page that typing `kyou` offers conversion candidates. iOS is unchanged.

- [#175](https://github.com/portabletext/thumbjar/pull/175) [`7ef999b`](https://github.com/portabletext/thumbjar/commit/7ef999bc601731edb66b1b883635a380b5e810bd) Thanks [@christianhg](https://github.com/christianhg)! - fix: continue Android setup when Gboard reopens on Languages

  On Android, `thumbjar run` no longer fails with `no node matching "^Languages$"` when Gboard's settings reopen on the Languages screen, as they can on a reused emulator. Setup continues from there for `--keyboard ja-JP` and for other Gboard languages and layouts.

  Setup can press Back up to three times to return from Add keyboard, its language search or the layout chooser. On an unfamiliar screen, setup stops without tapping or pressing Back and saves `out/gboard-missing-languages.xml`. iOS is unchanged.

- [#173](https://github.com/portabletext/thumbjar/pull/173) [`e906c10`](https://github.com/portabletext/thumbjar/commit/e906c10af81953bb01e51568c611bca45e23a707) Thanks [@christianhg](https://github.com/christianhg)! - fix: reuse a Gboard layout Android has registered but not enabled

  On a reused Android emulator, `thumbjar run --keyboard ja-JP` can now enable Japanese QWERTY when Gboard already lists it but Android has enabled only English. Setup no longer tries to add the same layout again in Gboard settings when it finds a single match.

  Setup can also reuse the English keyboard for the Japanese dictionary check and layouts for other languages, such as English Dvorak. iOS preparation is unchanged.

## 2.5.0

### Minor Changes

- [#161](https://github.com/portabletext/thumbjar/pull/161) [`79798d8`](https://github.com/portabletext/thumbjar/commit/79798d813c22f7e4ff5e9dd586cbd88befa82813) Thanks [@christianhg](https://github.com/christianhg)! - feat: run iOS tests on a tablet simulator with form

  Use `thumbjar setup ios --tablet` to add an iPad Pro 11-inch simulator alongside the iPhone. Set `form: 'tablet'` in `jarProject` and pass `--form tablet` to `thumbjar run --device ios`. Use `en-US` in portrait. Other iPads are refused, including through `THUMBJAR_IOS_UDID`. On iOS, `jarTarget()` returns the project's `form`, which defaults to `'phone'`. A simulator in landscape is now refused instead of typing, on iPhone and iPad.

- [#150](https://github.com/portabletext/thumbjar/pull/150) [`786f45f`](https://github.com/portabletext/thumbjar/commit/786f45f548f07a9a1339fbeac1e2274c1394018d) Thanks [@christianhg](https://github.com/christianhg)! - feat: let a test expect Gboard's conversion row to disappear

  Use `expectConversionRowGone(context)` from `thumbjar/vitest` in a `test.fails` test on Android. It matches only when the conversion row is no longer shown for a Japanese reading that the page still records as composing. A missing word in a visible row or a missing candidate on iOS remains a fault. A `conversion-row-gone` call that no test expects fails the file in every test.

- [#159](https://github.com/portabletext/thumbjar/pull/159) [`3eb23ce`](https://github.com/portabletext/thumbjar/commit/3eb23ce37a7fe2538df4c2d00113568d894a9cdf) Thanks [@christianhg](https://github.com/christianhg)! - feat: record keyup and the code and repeat of key events on the page

  Rebuild your page bundle with the updated `thumbjar/page`. `Run.events`, `Run.steps[].events` and failure summaries now include `keyup` events observed on the field. Exact event arrays and counts can change, including larger event counts in diagnostic taps.

  Both `keydown` and `keyup` records include the browser's `code` and `repeat`. Update exact object assertions even if you only check `keydown`. thumbjar does not pair events or wait for a release.

- [#151](https://github.com/portabletext/thumbjar/pull/151) [`be23c7d`](https://github.com/portabletext/thumbjar/commit/be23c7dffda5e08f566e4d5c86b5b4bc40661f0e) Thanks [@christianhg](https://github.com/christianhg)! - feat: double-tap the text and tap page controls with .doubleTap(at) and .tapPage(selector)

  Double tap a grapheme and assert the recorded `selectionAfter`, then tap a page control. Both platforms selected an English word; Japanese ranges differed (iOS `今日`, Android `は`), as did selections around emoji. The double tap has the same refusals as `.tap(at)` and does not promise a menu. A double tap that leaves no text selected fails its step, without a repeat: the iOS simulator sometimes takes one as two taps that only place the caret.

  A page tap requires one stable, fully visible top-document match. Invalid selectors, iframe targets, detached or empty elements and page, menu or keyboard coverage refuse without touching. The iOS menu can cover controls below the selection; Android's toolbar can appear after both checks. A trusted pointerdown confirms arrival, not a click. Missing arrival fails without a resend.

### Patch Changes

- [#156](https://github.com/portabletext/thumbjar/pull/156) [`f39466c`](https://github.com/portabletext/thumbjar/commit/f39466c1a55691333a142c388fa0326f7be4e3d0) Thanks [@christianhg](https://github.com/christianhg)! - fix: fail a test whose touch was refused as a case mistake, also under test.fails

  A `.tapCaret()`, `.tap(at)` or `.longPress(at)` refused as a mistake in the case now fails its test and its file in `test.fails` tests, in tests that catch the rejection and pass or skip, and when later calls succeed. The verdict and summary quote the refusal. Suites that passed only because a case mistake counted as the expected failure now fail.

- [#160](https://github.com/portabletext/thumbjar/pull/160) [`7edd3e8`](https://github.com/portabletext/thumbjar/commit/7edd3e80f3bccca74dae44b1c8aababc7309c543) Thanks [@christianhg](https://github.com/christianhg)! - fix: dismiss the keyboard switching tip during the iOS key-map walk

  The walk dismisses the switching sheet once, waits for it to close and reads the uncovered keys before tapping. If the sheet returns, the walk stops and reports the read. Unrelated Continue buttons are left alone.

- [#154](https://github.com/portabletext/thumbjar/pull/154) [`47c58d0`](https://github.com/portabletext/thumbjar/commit/47c58d04efc468e48082e65d0148681591cea41e) Thanks [@christianhg](https://github.com/christianhg)! - fix: correct the jarTarget example and the UnsupportedStepsError timing in the docs

  The `jarTarget()` example types through `jar(context).thumb.type(...)`, which compiles. `UnsupportedStepsError` and `openJar` say that an Android `.type` character Gboard has no key for rejects only once its key search on the device ends, after earlier steps may have run. The results guide reads a call with state `case-mistake` as a mistake in the case, and the `jarProject` docs give the readiness check of `--url` (any status below 400, no redirect followed) beside the HTTP 200 check of `--page`.

- [#166](https://github.com/portabletext/thumbjar/pull/166) [`d305b7b`](https://github.com/portabletext/thumbjar/commit/d305b7bbad71d0de5a39f63811e654001fabf285) Thanks [@christianhg](https://github.com/christianhg)! - fix: tap the iOS space key by position when committing a compose step

  `commit: 'space'` now taps the center of the space key on the live keyboard, even when its name is a blank on iPad or `次候補` during Romaji conversion. The step still records `space` and taps Return only if the composition stays open.

- [#167](https://github.com/portabletext/thumbjar/pull/167) [`057c268`](https://github.com/portabletext/thumbjar/commit/057c268ea9634296572d9ac8471dcd7c5cb31d9d) Thanks [@christianhg](https://github.com/christianhg)! - fix: keep the emoji keyboard enabled across iOS simulator reboots

  iOS runs now enable the emoji keyboard after the text keyboards, so the keyboard's bottom row is the same on every boot and the cached key map keeps matching. A booted simulator without emoji is reseeded once, and preparation fails if iOS drops emoji after boot. The next iOS run rebuilds its cached key map once.

- [#165](https://github.com/portabletext/thumbjar/pull/165) [`d8a6cbf`](https://github.com/portabletext/thumbjar/commit/d8a6cbfeb263aea288068c321ce27615c8442318) Thanks [@christianhg](https://github.com/christianhg)! - fix: reach the iPad auto-capitals page when the iOS key-map walk resets

  On the English iPad keyboard, automatic capitals keep `,` and `.` where manual Shift shows `!` and `?`. The walk now taps delete on the empty letters page to return to automatic capitals and map both pages. If the same letters remain after waiting and reading the keyboard again, the walk taps delete a second time, on the English iPad keyboard only. This change invalidates cached iOS key maps, so the next run rebuilds them.

- [#157](https://github.com/portabletext/thumbjar/pull/157) [`efa1f72`](https://github.com/portabletext/thumbjar/commit/efa1f722231ca6b1030808e1293d74e715e3ed64) Thanks [@christianhg](https://github.com/christianhg)! - fix: keep iPad-only keys out of the iOS key map

  The iOS key map now leaves out iPad-only controls (tab, caps lock, Hide keyboard, Undo, Redo) before it numbers the keys, so a keyboard page keeps one identity when Undo and Redo move between reads. Where the iPad lists two space nodes at the same place, the map keeps one. Cached iOS key maps are rebuilt on the next run.

- [#163](https://github.com/portabletext/thumbjar/pull/163) [`fa4ea8a`](https://github.com/portabletext/thumbjar/commit/fa4ea8a9ba5cc59a71243fbe21870ee7498f9291) Thanks [@christianhg](https://github.com/christianhg)! - fix: keep the key map when the page receives a key but drops the input

  On iOS, if the page records the expected `keydown` without an insertion on the last tap of `.type()`, the step ends `done`. Check `events` and `stateAfter` for the page's response. If characters remain, the step fails and names the text not typed, without deleting the cached map. Android is unchanged: Gboard's keydowns never name the key, so a tap that types nothing still fails the step and keeps the map.

- [#149](https://github.com/portabletext/thumbjar/pull/149) [`dffb96b`](https://github.com/portabletext/thumbjar/commit/dffb96b4b1b9da36ba38ac7186023f8e39ae27ed) Thanks [@christianhg](https://github.com/christianhg)! - fix: keep iOS key maps apart by simulator device type

  The first run for each simulator device type rebuilds the keyboard map. If the device type is missing, unreadable or not a simulator device type identifier, the run notes why and walks the keyboard without reading or writing the cache.

- [#152](https://github.com/portabletext/thumbjar/pull/152) [`b8ec8f9`](https://github.com/portabletext/thumbjar/commit/b8ec8f983f028bf6fd76f2c77627ed62235acdd4) Thanks [@christianhg](https://github.com/christianhg)! - fix: fail the file when a declared call completed and its test then skipped

  A `test.fails` test that declares `expectPageException`, whose call completes without a page exception and which then calls `context.skip()`, now fails the file, as the docs describe. Before, the file passed when no other test in it failed.

- [#153](https://github.com/portabletext/thumbjar/pull/153) [`e0b5c04`](https://github.com/portabletext/thumbjar/commit/e0b5c04438a5ac61f3c98e1f90321c68272f9b5c) Thanks [@christianhg](https://github.com/christianhg)! - fix: tap the caret on an empty line whose br sits in inline wrappers

  When the caret has no rectangle, `.tapCaret()` can now tap the content start of an empty block containing a single chain of plain inline wrappers around one `<br>`. The selection check still compares text offsets, not DOM points.

## 2.4.1

### Patch Changes

- [#147](https://github.com/portabletext/thumbjar/pull/147) [`1405ac5`](https://github.com/portabletext/thumbjar/commit/1405ac5280f09714d12afae37bb7feedaee8d2d2) Thanks [@christianhg](https://github.com/christianhg)! - fix: record what the iOS key-map page saw when the keyboard never appears

  When both keyboard waits expire, `thumbjar run` saves the page's event reports alongside the timing of both taps in `out/ios-key-map-events.json`. If the file can't be written, the run logs why and keeps the original keyboard failure. This works with every WebdriverIO version thumbjar supports, including 9.27 to 9.32, which report the expired wait without an error code.

## 2.4.0

### Minor Changes

- [#143](https://github.com/portabletext/thumbjar/pull/143) [`b2b42bd`](https://github.com/portabletext/thumbjar/commit/b2b42bd412ab85400f1e773cb8a92f9cb1175332) Thanks [@christianhg](https://github.com/christianhg)! - feat: setup ios prepares WebDriverAgent to skip the first Xcode build

  `thumbjar setup ios` now downloads and validates Appium's prebuilt WebDriverAgent. If either step fails, setup stops with an error. Fix the reported problem and rerun `thumbjar setup ios`.

  On iOS 17 or later, the first session uses the prepared runner instead of building WebDriverAgent with Xcode. If you run your own Appium server, nothing changes.

  Setup stops before downloading when Node runs as a different architecture than the Mac, such as x64 Node under Rosetta, and asks for a native Node. A failed download never removes an already prepared runner.

  Setup reads the Mac's architecture from `sysctl` and stops if it cannot, rather than trusting what a translated Node reports.

### Patch Changes

- [#146](https://github.com/portabletext/thumbjar/pull/146) [`bca9abe`](https://github.com/portabletext/thumbjar/commit/bca9abed9fd95a48a3859c49a241bfe2ad01f188) Thanks [@christianhg](https://github.com/christianhg)! - fix: start the iOS prep failure captures together

  After iOS preparation fails, the screenshot, process list and simulator log now start together under the same 60-second deadline. A slow screenshot or process list can no longer delay the start of the log read. `prep-diagnostics.txt` records each capture's elapsed time and when the log first produced output, or whether it produced none.

- [#142](https://github.com/portabletext/thumbjar/pull/142) [`7082f41`](https://github.com/portabletext/thumbjar/commit/7082f41ecd2aaa50504bf2e9893f7efa75fa40fd) Thanks [@christianhg](https://github.com/christianhg)! - fix: stop turning off Safari's fraud warning on iOS

  iOS sessions no longer ask Appium for `safariIgnoreFraudWarning`. With it, Appium updated Safari's preferences at the start of every session, a step with no deadline that took 142 to 424 s on some first sessions after the simulator booted. thumbjar now leaves Safari's fraud-warning setting as the simulator has it: on a fresh simulator the warning is on, as on a phone, so a page on a public host that Safari flags shows Safari's warning instead. A simulator that earlier versions ran on keeps the warning off.

- [#145](https://github.com/portabletext/thumbjar/pull/145) [`1fe24e6`](https://github.com/portabletext/thumbjar/commit/1fe24e649f7cc7a9be2577bec2fc7a7aabf2da5c) Thanks [@christianhg](https://github.com/christianhg)! - fix: start the page server before the device boots

  `thumbjar run` waits for the page to answer before booting the device, so the server no longer has to start on a busy host just after boot. If the server exits during boot, the run reports it and skips preparation and your command. The `--server` command gets the page port and Android's `adb` path, but not the device identifiers set at boot.

## 2.3.0

### Minor Changes

- [#138](https://github.com/portabletext/thumbjar/pull/138) [`22ef8ac`](https://github.com/portabletext/thumbjar/commit/22ef8ac9cc6c29820c5349ca3daac1724ff06002) Thanks [@christianhg](https://github.com/christianhg)! - feat: read the project's device and keyboard with jarTarget()

  A test file can call `jarTarget()` from `thumbjar/vitest` to get its `jarProject` project's device, keyboard and, on Android, layout, typed so that checking `device` narrows it: `const enterTest = jarTarget().device === 'ios' ? test.fails : test`. It works at the top of a test file, while Vitest collects it, and inside tests; importing `thumbjar/vitest` reads nothing. It replaces a hand-made `provide` in the config and `inject` in the test. Called in a config file, or when the metadata is missing or not one this thumbjar supports, it throws saying why. Once thumbjar's global setup has passed, the values match what `thumbjar run` prepared. Nothing else changes.

- [#129](https://github.com/portabletext/thumbjar/pull/129) [`289df6d`](https://github.com/portabletext/thumbjar/commit/289df6dac6ded3788e2068d49536788a5729594e) Thanks [@christianhg](https://github.com/christianhg)! - feat: record the field's keydown in run events

  `run.events` and each `step.events` now include the field's `keydown` events, in the order the page saw them, each with `key`, `keyCode`, `shiftKey`, `isComposing`, `cancelable`, the field's `text` and `selection`, and `defaultPrevented` once the dispatch is over. A test that filters events by `type` sees no change. A test that compares a whole event list or counts events now sees the keydowns too.

  Only keydowns that reach `connectJar`'s listener on the field are recorded. A listener on an ancestor that stops the event during capture, or one on the field that calls `stopImmediatePropagation()` first, hides it.

  On iOS, a step whose keys reach the page only as keydowns the page leaves alone still fails as typing nothing. A key the page cancels in `keydown` counts as handled. iOS can close a composition a second time, with an empty `compositionend`, a moment after the first. If that duplicate end reaches the page after the next step's key, thumbjar can't attribute it to either step, so the run now fails saying so.

- [#140](https://github.com/portabletext/thumbjar/pull/140) [`b73e762`](https://github.com/portabletext/thumbjar/commit/b73e762b1eee0b00700372b12a216ca6e84322b3) Thanks [@christianhg](https://github.com/christianhg)! - feat: tap and long-press the text with .tap(at) and .longPress(at)

  `.tap(at)` and `.longPress(at)`, or `{type: 'tap', at}` and `{type: 'longPress', at}` in `.steps(list)`, touch the screen natively on the middle of grapheme `at` of the field's text, counting graphemes from 0 as `selectionAfter` does, on Android and iOS. A long press holds for the platform's long press. The page decides where the caret or the selection lands, and the step's `selectionAfter` records it. After `.page('load', 'hello world')`, `.tap(6)` puts the caret at 7 on Android and 6 on iOS. The step waits until the page saw the touch end in the field and then rendered three frames in a row with no selection change, counted from after the finger lifted. That is an observed quiet period, not a signal that the browser finished: a selection change later than that is recorded by the next step.

  On iOS, a long press in editable text places the caret, as on a real iPhone. Android selects the word: `.longPress(8)` on `hello world` selects 6–11 on Android and leaves the caret at 11 on iOS.

  Each step refuses before touching, failing the test unretried as a mistake in the case, when the field has no grapheme `at`, is an `input` or a `textarea`, or the grapheme is outside the visual viewport or covered. A grapheme the driver cannot place, such as one split across two lines, is a driver fault. Text may be selected before either step, and the selection may still be moving from the step before: a selection change alone does not refuse the touch.

- [#135](https://github.com/portabletext/thumbjar/pull/135) [`b5563d8`](https://github.com/portabletext/thumbjar/commit/b5563d8e89f4752c3413a279fa42071406528e23) Thanks [@christianhg](https://github.com/christianhg)! - feat: tap the caret natively with .tapCaret()

  `.tapCaret()`, or `{type: 'tapCaret'}` in `.steps(list)`, taps the screen where the field's caret is, on Android and iOS, so the keyboard sees a user's tap at the caret. After a page step loads text, it makes the iOS keyboard read that text: after `.page('load', 'x').thumb.tapCaret()`, `.keys('the')` starts with a lowercase `t` where it started with `T`. The step types nothing and leaves the selection where it was.

  It refuses before touching, naming why. Text selected, no caret, an `input` or a `textarea`, a caret off screen or covered, or a page bundling an older `thumbjar/page` is a mistake in the case: the test fails as on a malformed step, the call does not retry it, and `calls.jsonl` records its state as `case-mistake`. When the driver has no reliable place to tap, such as two editors of the field's size, it ends as a driver fault. After the tap it waits until the page sees the touch end in the field, for as long as the attempt or test allows, and fails when the tap was not observed or the selection moved.

### Patch Changes

- [#128](https://github.com/portabletext/thumbjar/pull/128) [`5d52afb`](https://github.com/portabletext/thumbjar/commit/5d52afb702aefe9a8e1b1b23865bf56168bf6e63) Thanks [@christianhg](https://github.com/christianhg)! - fix: keep Safari running between iOS tests

  Safari stays running between iOS tests, avoiding the relaunch that could make it fail to connect, and sessions open faster. thumbjar does not clear Safari's site data, so durable data (cookies, `localStorage`, IndexedDB, cache) can now carry over to later tests and to later runs on a reused simulator, and `sessionStorage` may carry over while Safari's tab survives. To start clean, have your page clear the state it relies on. A different port isolates `localStorage`, IndexedDB and cache, but not cookies. Android already keeps its site data. See [what carries over between tests](docs/running.md#what-carries-over-between-tests).

- [#137](https://github.com/portabletext/thumbjar/pull/137) [`6e2e8ec`](https://github.com/portabletext/thumbjar/commit/6e2e8ec938cb468ecc7452740e942ec1e855e181) Thanks [@christianhg](https://github.com/christianhg)! - fix: a reused iOS simulator restarts a Safari that predates the tips switch

  On a reused iOS simulator, preparation now restarts a Safari that was already running, so it reads the switch that hides its tips. Tests don't see a difference yet, since each test session still relaunches Safari. It is needed before Safari can stay running between tests. Preparation can now fail when the simulator's process list can't be read, or when stopping Safari fails.

## 2.2.0

### Minor Changes

- [#126](https://github.com/portabletext/thumbjar/pull/126) [`b5038bd`](https://github.com/portabletext/thumbjar/commit/b5038bd9a9e4fa85d5b148e679b5d8662c344f5c) Thanks [@christianhg](https://github.com/christianhg)! - feat: pin a known page crash in a `test.fails` test with `expectPageException`

  `expectPageException(context, /removeChild/)` from `thumbjar/vitest` starts a chain like `jar(context)`. When its call ends on a page exception whose message matches, the test is an expected failure, the test file passes, and the verdict and job summary show the message.

  Use it only in a `test.fails` test, as the test's last awaited call. Any other ending fails the test file: an exception that does not match, another call after it, a call a timeout cut off, or a chain never run or awaited. A test that uses it must not use `retry` or `repeats`; the file fails and says so, even if the test catches the refusal and skips. A skip does not hide a call that finished: it is judged as if the test had ended there, and only a call skipped for a case the keyboard cannot drive, or a chain never run, leaves the declaration undecided. When the bug is fixed, the call completes and the test is reported as an unexpected pass, `failed` in the verdict.

  A `test.fails` test without `expectPageException` fails its file when the page throws, as before.

### Patch Changes

- [#133](https://github.com/portabletext/thumbjar/pull/133) [`a411bcb`](https://github.com/portabletext/thumbjar/commit/a411bcbe476efe0b8aeca5691de4ec0fbce70ac3) Thanks [@christianhg](https://github.com/christianhg)! - fix: Japanese Gboard finds `)` and other named symbols without probing the whole panel

  On the Japanese Gboard keyboard, typing `)`, `(`, `!` or `^` from the symbol panel now tries the key for that symbol first instead of testing the panel's keys in order.

- [#134](https://github.com/portabletext/thumbjar/pull/134) [`af2ed53`](https://github.com/portabletext/thumbjar/commit/af2ed53b5b115445b3ac995c51d86aaf56b976c1) Thanks [@christianhg](https://github.com/christianhg)! - fix: thumbjar run reuses a booted iOS simulator it set up earlier

  `thumbjar run` read `keyboard-audio` in a way plutil refuses for a boolean, so it never saw a simulator as seeded and shut down and rebooted one that was already set up. An already-booted simulator whose keyboards are settled and whose key clicks are off is now reused, with no shutdown or boot. Upgrading: such a simulator is reused where it was rebooted before. Preparation still runs on it.

## 2.1.2

### Patch Changes

- [#111](https://github.com/portabletext/thumbjar/pull/111) [`bcae95c`](https://github.com/portabletext/thumbjar/commit/bcae95ce4edfca0f76748dda02efd27b2d9cf371) Thanks [@christianhg](https://github.com/christianhg)! - fix: capture diagnostics when iOS preparation fails

  When the iOS simulator's preparation fails, `thumbjar run` now saves a screenshot, the simulator's process list and its Safari and inspector log in `out/` before the run shuts the simulator down, and `out/prep-diagnostics.txt` says how each capture went. The preparation's own failure is unchanged.

- [#109](https://github.com/portabletext/thumbjar/pull/109) [`2569df1`](https://github.com/portabletext/thumbjar/commit/2569df1966bd6e8f24f6a04f803fc63a1b85fc9f) Thanks [@christianhg](https://github.com/christianhg)! - fix: report an openJar run nobody awaited when it fails

  A failing `openJar()` run that is never awaited now reaches the process as an unhandled rejection.

## 2.1.1

### Patch Changes

- [#124](https://github.com/portabletext/thumbjar/pull/124) [`26184af`](https://github.com/portabletext/thumbjar/commit/26184af9800ff96437e46a262dbf0317fb0a2b2a) Thanks [@christianhg](https://github.com/christianhg)! - fix: record what each run ran on in `verdict.json` and the step summary

  Each `verdict.json` entry now has a `ranOn` object with the versions read from the run's device: `os`, `build` and `model`, plus `keyboard` (Gboard's version, or the iOS simulator's keyboards), `browser`, `imageTag` and `imageRevision` on Android, or `appium` and, when `run` started Appium itself, `driver` on iOS; a value that could not be read is left out.

  The step summary shows them on one `Ran on:` line under its table, such as `Ran on: iOS 26.2 (23C54), iPhone 17, Appium 4.0.0, XCUITest 13.1.3`.

## 2.1.0

### Minor Changes

- [#122](https://github.com/portabletext/thumbjar/pull/122) [`6965fac`](https://github.com/portabletext/thumbjar/commit/6965fac35fd5c6ed41ac37cdc5dc0a64b1d2866b) Thanks [@christianhg](https://github.com/christianhg)! - feat: test a page a dev server serves with `thumbjar run --url`

  `thumbjar run --url http://localhost:5173/ --server 'vite --host 127.0.0.1 --port 5173 --strictPort'` starts Vite, waits until the page answers, and stops Vite when the run ends, so the page needs no build step. Without `--server`, `--url` tests a page that is already being served.

  The run fails before it prepares the device when the page does not answer, and with `--server` also when something else already answers at the URL or the server exits first.

## 2.0.0

### Major Changes

- [#75](https://github.com/portabletext/thumbjar/pull/75) [`12d11af`](https://github.com/portabletext/thumbjar/commit/12d11af03adbfaf8b805b0890f2317e22d0779e4) Thanks [@christianhg](https://github.com/christianhg)! - feat!: replace `recordInput` with `connectJar`, which takes the field and returns `disconnect`

  In the page under test, import `connectJar` instead of `recordInput` and pass the field the keyboard types into: a `textarea`, a text `input` or a `contenteditable` element. `field` is required. `getText`, `getState` and `actions` are as before.

  ```ts
  // Before
  import {recordInput} from 'thumbjar/page'

  recordInput({getText: () => field.textContent, actions})

  // After
  import {connectJar} from 'thumbjar/page'

  const disconnect = connectJar({
    field,
    getText: () => field.textContent,
    actions,
  })
  ```

  `connectJar` returns `disconnect`. Call it when the field goes away; a page that keeps its field until it unloads can ignore it. In React, return it from the effect that mounts the editor. Calling `connectJar` again before `disconnect` throws `this page is already connected to the jar`.

  `getState` returns `Json`, so a value JSON cannot hold no longer compiles. A DOM object such as a `Selection` reached the run as `{}`; return the parts your test asserts on instead:

  ```ts
  // Before: compiled, and `run.state` was {selection: {}}
  getState: () => ({selection: getSelection()})

  // After
  getState: () => ({caret: getSelection()?.focusOffset ?? null})
  ```

  Readonly arrays and objects are accepted. A value typed by an `interface` is not, since TypeScript gives an interface no index signature; declare its shape with `type`. `thumbjar/page` exports the types `Json` and `ConnectJarOptions`, so a browser-only workspace types both without importing from `thumbjar`.

  - `TEXT_FIELD_SELECTOR` is removed. Find the field in your page and pass it as `field`.
  - Events are not printed into a `#log` element. Render your own diagnostics if you want them on the page.
  - `window.__state`, `window.__action`, `window.__field` and `window.__selection` are removed, with their `Window` types. In a test, read `run.text` and `run.state`.
  - An action's handler is typed `(args: Json) => …`: a step without `args` passes `null`.

- [#76](https://github.com/portabletext/thumbjar/pull/76) [`42814cb`](https://github.com/portabletext/thumbjar/commit/42814cbdb4bbd54c99e48e4545f178eb6f292e9c) Thanks [@christianhg](https://github.com/christianhg)! - feat!: replace `runOnDevice` with the `jar(context)` chain

  A device test starts a chain with `jar(context)` from `thumbjar/vitest` and ends it with `.run()`. `runOnDevice` is removed, with its `url`, `keyboard` and `prefix` options: the keyboard comes from `thumbjar run --keyboard`, which the project checks, and the page from `thumbjar run --page`.

  ```ts
  // Before
  import {runOnDevice} from 'thumbjar'

  const run = await runOnDevice(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja',
    prefix: 'x',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ],
  })

  // After
  import {jar} from 'thumbjar/vitest'

  const run = await jar(context)
    .page('load', 'x')
    .thumb.keys('kyou')
    .pick('今日')
    .enter()
    .run()
  ```

  A chain has a page side and a finger side. `.thumb` switches to the finger side, and `.page(name, args)` switches back, so steps chain in any order. The finger side has `.keys(letters).pick(candidate)` and `.keys(letters).space()` for a composed word, `.keys(letters)` alone to leave it open (Android only), `.type(text)` for text that never commits, `.enter()` and `.backspace(times)`.

  The driver no longer adds a `prefix` search parameter to the page URL. The page owns the field's starting text: type it, create it when the page loads, or set it with an action the page defines and the chain calls with `.page(name, args)`, as `load` does above. Remove `prefix: ''` from calls with no starting text. The load is `run.steps[0]`, so assertions on the steps after it shift by one. The result JSON no longer has a `prefix` field.

  A step that is not a step now fails the test, before anything reaches the device, naming each by its position and type. A skipped test passes the run and tells you nothing about your editor, so fix the step it names. That covers `null` in a list of steps, `.backspace(0)`, `.page('')` and `.keys('Hello')`: `.keys` takes lowercase `a` to `z`, so write `.type('Hello')` for text with its case.

  Await every chain's `.run()`. A test that never runs its chain, or ends before `.run()` finishes, fails saying so.

  To keep steps as data, pass them to `.steps(list)`. `Step` changed: a `compose` step needs `commit`, so write `commit: 'space'` where you left it out; a `compose` step with `text` becomes `{type: 'type', text}`, which does not tap Space, so end the text with a space where you relied on it; a `page` step names its action in `name`, not `action`.

  `thumbjar` exports the types `Step`, `Run` and `Json`. The other step and result types, and `Verdict`, are removed: reach a step record as `Run['steps'][number]`. `verdict.json` is documented in docs/running.md.

- [#74](https://github.com/portabletext/thumbjar/pull/74) [`153048f`](https://github.com/portabletext/thumbjar/commit/153048f460f6d9c4810447668b1ec34413d9b944) Thanks [@christianhg](https://github.com/christianhg)! - feat!: replace `deviceProject` with `jarProject`, which takes the device and keyboard

  Rename `deviceProject` to `jarProject` and `DeviceProjectOptions` to `JarProjectOptions`. A project names its `device`, `'android'` or `'ios'`, and its `keyboard`, a regional tag such as `ja-JP` or `en-US`, which moves from each `runOnDevice` call to the project. Use one project per keyboard. `layout` names a Gboard layout.

  ```ts
  // Before
  import {deviceProject} from 'thumbjar/vitest'

  deviceProject({
    include: ['tests/*.test.ts'],
    outDir: 'out',
    pageUrl: 'http://localhost:8765/editor.html',
    pageHint: 'Build the page and run `thumbjar serve dist` first.',
  })

  // After
  import {jarProject} from 'thumbjar/vitest'

  jarProject({
    device: 'android',
    keyboard: 'ja-JP',
    include: ['tests/ja.test.ts'],
  })
  jarProject({
    device: 'android',
    keyboard: 'en-US',
    include: ['tests/en.test.ts'],
  })
  ```

  `pageUrl`, `pageHint`, `outDir` and `summaryFile` are removed. Run the command under `thumbjar run`, which serves the page from `--page`, prepares the device and fails the run before any test when its device or keyboard is not the project's. The job summary goes to `GITHUB_STEP_SUMMARY`.

  Without `name`, a project is named after its keyboard (`en-US`, `ja-JP`, `ios-en-US`), so two projects on one keyboard each need a `name`.

  `setupFiles` is removed. Add your own with Vitest's `mergeConfig`; they still run after thumbjar's:

  ```ts
  import {mergeConfig} from 'vitest/config'

  mergeConfig(
    jarProject({
      device: 'android',
      keyboard: 'en-US',
      include: ['tests/*.test.ts'],
    }),
    {test: {setupFiles: ['tests/setup.ts']}},
  )
  ```

  Each `.run()` writes its files to `out/<project>/<test name>/<n>/` under the directory you start `thumbjar run` in, numbered from 1, in place of `out/<keyboard>-<test name>*`. If you collect artifacts by name, read the paths from the `artifacts` of each test in `out/verdict.json`, such as `ja-JP/kyou-converts/1/kyou-converts.json`. `THUMBJAR_OUT_DIR` is not read, and `thumbjar/vitest` no longer provides `thumbjarDevice`, `thumbjarPageUrl`, `thumbjarPageHint` or `thumbjarSummaryFile` to `inject`.

- [#52](https://github.com/portabletext/thumbjar/pull/52) [`52bd9ec`](https://github.com/portabletext/thumbjar/commit/52bd9ec40b980c5943cea5e247907e37248de30e) Thanks [@christianhg](https://github.com/christianhg)! - feat!: run thumbjar in CI as plain setup and run steps

  The `portabletext/thumbjar/android` GitHub action is removed. Run thumbjar as plain steps after the steps that install your dependencies and build the page:

  ```yaml
  # Before
  - uses: portabletext/thumbjar/android@v1
    with:
      test: tests/ja.test.ts
      keyboard: ja
      page-dir: dist
      config: vitest.config.ts
      project: device

  # After
  - run: npx thumbjar setup android --with-kvm
  - run: npx thumbjar run --device android --keyboard ja-JP --page dist/index.html -- vitest run tests/ja.test.ts
  - if: always()
    uses: actions/upload-artifact@v7
    with: {name: thumbjar, path: out/}
  ```

  Move each input as follows. `test`, `config` and `project` become the arguments of your own `vitest run`. `keyboard` becomes `--keyboard`, with `ja-JP` or `en-US`. `page-dir` becomes `--page`, naming the page file inside that directory. `working-directory` becomes the steps' `working-directory`, with the upload's `path` under it. `artifact-name` is yours to set on the upload step. `out-dir`, `api-level` and `emulator-build` have no replacement: diagnostics go to `out/`, and `thumbjar setup android` installs the API 36 image and the pinned emulator. The action's SDK image cache has no replacement either.

  `thumbjar fetch-u2-jar` and the `thumbjar ci android` commands are removed. The uiautomator2 server jar ships in the package, and `thumbjar run` retries once on a fresh emulator when the first one fails as infrastructure. See docs/ci.md.

  On Linux, `thumbjar setup android --with-kvm` lets every user open `/dev/kvm`, as the action did. It prints the commands it runs and, when it cannot use `sudo -n`, fails with the commands to run yourself.

- [#114](https://github.com/portabletext/thumbjar/pull/114) [`6f41fcf`](https://github.com/portabletext/thumbjar/commit/6f41fcf4651e235c58aaf7414e166890a88e166f) Thanks [@christianhg](https://github.com/christianhg)! - feat!: `thumbjar run` takes the device, keyboard and page as flags and runs your command

  `thumbjar run` no longer runs a test file for you. Name the device, keyboard and built page file as flags, then put your own command after `--`: `vitest run`, `node --test` or a script of your own. It prepares the device, serves the page's directory, runs your command and exits with the command's status.

  ```sh
  # Before
  npx thumbjar run tests/ja-JP.test.ts --keyboard ja --page-dir dist \
    --config vitest.config.ts --project device

  # After
  npx thumbjar run --device android --keyboard ja-JP --page dist/index.html \
    -- vitest run --project ja-JP tests/ja-JP.test.ts
  ```

  `--keyboard` takes a regional tag, `ja-JP` or `en-US` instead of `ja` or `en`. `--page` names the page file inside the directory `--page-dir` named. `--config` and `--project` go to your own command after `--`. `--layout` names a Gboard layout. `--out-dir` has no replacement: diagnostics go to `out/` under the directory you start `thumbjar run` in.

  `thumbjar run` empties `out/` before it starts, so the directory holds only that run's files. Move anything you keep there somewhere else first. When `out/` is a symlink, it removes only `verdict.json`, `calls.jsonl` and `tests.jsonl` and leaves the rest. A page that does not answer fails the run with `PREP FAILED: no test page at <url>, see http.log` before your command starts.

  `thumbjar prepare` is no longer a command you run: `thumbjar run` prepares the device.

- [#77](https://github.com/portabletext/thumbjar/pull/77) [`1946998`](https://github.com/portabletext/thumbjar/commit/1946998734f871e2cbfea03ef7ff4d7f70800b13) Thanks [@christianhg](https://github.com/christianhg)! - feat!: `thumbjar run` stops itself after 195 minutes, and the run budget exports are removed

  `thumbjar run` stops itself after 195 minutes, its retry included, and closes the device it booted. Give the run step one fixed `timeout-minutes: 200` in place of one computed from how many tests the file holds:

  ```yaml
  # Before
  strategy:
    matrix:
      include:
        - {keyboard: ja, runMinutes: 62}
        - {keyboard: en, runMinutes: 50}
  steps:
    - run: >-
        npx thumbjar run tests/${{ matrix.keyboard }}.test.ts --keyboard ${{ matrix.keyboard }}
        --page-dir dist --config vitest.config.ts --project device
      timeout-minutes: ${{ matrix.runMinutes }}

  # After
  strategy:
    matrix:
      keyboard: [ja-JP, en-US]
  steps:
    - run: >-
        npx thumbjar run --device android --keyboard ${{ matrix.keyboard }} --page dist/index.html
        -- vitest run tests/${{ matrix.keyboard }}.test.ts
      timeout-minutes: 200
  ```

  Delete every `// thumbjar-test-count: N` line and any test that checks one. `thumbjar/vitest` no longer exports `countDeviceTests`, `deviceTestFileSeconds`, `prepWorstSeconds`, `runStepWorstSeconds`, `EMULATOR_BOOT_SECONDS` or `FETCH_U2_JAR_WORST_SECONDS`. Remove their imports and the arithmetic built on them. See docs/ci.md.

- [#73](https://github.com/portabletext/thumbjar/pull/73) [`79bb8ed`](https://github.com/portabletext/thumbjar/commit/79bb8ed0cb0ad101f169907f35e94d5a9fc2af4f) Thanks [@christianhg](https://github.com/christianhg)! - feat!: replace `thumbjar/testing` with Vitest's `startVitest` and rename the iOS simulator variables

  `thumbjar/testing` is removed. Where you called `runSuite` to run one test file inside another test, call Vitest's own `startVitest` and read the file's state from it. The inner run loads your config, so name the device project that includes the file, and give the outer test a timeout as long as a device test's (`661_000` ms on Android, `1_500_000` ms on iOS):

  ```ts
  // Before
  import {runSuite} from 'thumbjar/testing'

  const result = await runSuite({
    root,
    file: 'fixtures/kyou.ts',
    setupFiles: [],
  })
  expect(result.file).toBe('failed')

  // After
  import {startVitest} from 'vitest/node'

  // In a test declared with `{timeout: 661_000}`
  const exitCode = process.exitCode
  const vitest = await startVitest('test', ['fixtures/kyou.ts'], {
    root,
    watch: false,
    project: ['ja-JP'],
    reporters: [],
  })
  const [testModule] = vitest.state.getTestModules()
  const state = testModule!.state()
  await vitest.close()
  // A failing inner run sets this process's exit code, which would fail the outer run too.
  process.exitCode = exitCode
  expect(state).toBe('failed')
  ```

  The iOS simulator is selected with `THUMBJAR_IOS_UDID` and `THUMBJAR_IOS_VERSION`. Rename `UDID` to `THUMBJAR_IOS_UDID` and `IOS_VERSION` to `THUMBJAR_IOS_VERSION` where you set them; thumbjar ignores the old names.

### Minor Changes

- [#64](https://github.com/portabletext/thumbjar/pull/64) [`88fe251`](https://github.com/portabletext/thumbjar/commit/88fe2516af1d0a4908d2f2e772a005a3bc708293) Thanks [@christianhg](https://github.com/christianhg)! - feat: `.type(text)` types any character the keyboard has a key for, in the case given

  `.type('Hello World')` types `Hello World` on Android and iOS, with the keyboard's Shift key and symbol pages, in the case you give. In 1.2.1 a `text` step skipped the test on iOS and typed only lowercase letters, `-` and space on Android.

  ```ts
  await jar(context).thumb.type('# **bold** (x)!').run()
  ```

  On English Gboard that covers the letters, the digits and `@ # $ _ & - + ( ) / * " ' : ; ! ? , .`. On Japanese Gboard it covers the number pad and the symbol panel (`# * @ ! ? ~ € £ © ℃ ° …`), and kana go in `.keys` as romaji. On iOS it covers the pages of the simulator keyboard. A space while the Japanese iOS keyboard shows capitals types the space.

  A character the keyboard has no key for skips the test with a note naming the character, and a skipped test is not a pass: read `out/verdict.json`, where it has no `outcome`. On iOS the test skips before Safari opens. On Android it skips after a search of Gboard's rich symbol pages that takes up to 90 seconds of the 180-second attempt, and the note names the pages searched. If time runs out, the error names the character and the next run reuses the keys found so far.

  The first run maps the keyboard: allow up to 7 minutes on a fresh Android emulator for English, 17 for Japanese. The map is cached for later runs. On iOS, `thumbjar run` maps the simulator's keyboard once per runtime and keeps it in `~/.thumbjar`.

- [#99](https://github.com/portabletext/thumbjar/pull/99) [`976f018`](https://github.com/portabletext/thumbjar/commit/976f0186f20828511b7f89ff2929db49665fdb35) Thanks [@christianhg](https://github.com/christianhg)! - feat: export the `Jar`, `Thumb` and `Keys` chain types

  A test helper that takes or returns a chain can name its type. `jar(context)` returns a `Jar`, `.thumb` a `Thumb`, and `.keys(letters)` a `Keys`, the finger side where `.pick` and `.space` commit the word:

  ```ts
  import type {Jar, Keys, Thumb} from 'thumbjar'
  import {jar} from 'thumbjar/vitest'
  import type {TestContext} from 'vitest'

  function opened(context: TestContext, text: string): Jar {
    return jar(context).page('load', text)
  }

  function committed(word: Keys, candidate: string): Thumb {
    return word.pick(candidate)
  }
  ```

- [#59](https://github.com/portabletext/thumbjar/pull/59) [`0be02c7`](https://github.com/portabletext/thumbjar/commit/0be02c7544729ec9c7dbf635443d70633492e1b6) Thanks [@christianhg](https://github.com/christianhg)! - feat: run `enter`, `backspace` and page steps on the iOS Simulator

  Cases with `.enter()`, `.backspace(times)` and `.page(name, args)` steps run on the iOS Simulator instead of being skipped. `.enter()` taps Return, `.backspace()` taps Delete `times` times, once by default, and `.page()` awaits the action the page registered in `connectJar({actions})` for up to 10 seconds, and each step records what the page did after it.

  An unknown action or a handler that throws fails the step as a page exception, as on Android. An action that does not settle within 10 seconds fails the step naming the action.

- [#106](https://github.com/portabletext/thumbjar/pull/106) [`d3b4d1f`](https://github.com/portabletext/thumbjar/commit/d3b4d1f69e5760405c5eb13dd8ace41bfd8ad492) Thanks [@christianhg](https://github.com/christianhg)! - feat: add `openJar`, which types on the device `thumbjar run` prepared without a test runner

  `openJar()` from `thumbjar` returns the same chain as `jar(context)`, so a device case can be written for any test runner or none. Run the command under `thumbjar run`, which prepares the device the chain types on.

  ```ts
  import {openJar} from 'thumbjar'

  const run = await openJar()
    .page('load', 'x')
    .thumb.keys('kyou')
    .pick('今日')
    .run()
  ```

  Two options say what only the runner around it knows: `signal` aborts the device work in flight when a test times out, and `name` names the call's artifact folder. A step the keyboard cannot drive rejects with the exported `UnsupportedStepsError`, and its `note` names each step and why. The check runs before any device work, except for an Android `.type` character with no key, which is found only during the run, so earlier steps may already have run.

  The workers of one command take turns on the device, so a command that runs several of them never has two typing at once. After your command exits, `thumbjar run` writes `verdict.json` and the GitHub summary from what the calls and Vitest tests recorded in `out/`.

- [#69](https://github.com/portabletext/thumbjar/pull/69) [`07f0c14`](https://github.com/portabletext/thumbjar/commit/07f0c147c566d66c0f404366d2c09543e6efb220) Thanks [@christianhg](https://github.com/christianhg)! - feat: ship the uiautomator2 server jar in the package

  thumbjar ships the uiautomator2 server jar it installs on the device, its own build of it, so nothing downloads it and `thumbjar fetch-u2-jar` is not needed. The next run installs the jar on the device and `thumbjar setup android` checks it without the network.

  Delete `u2.jar` from `node_modules/.cache/thumbjar/` or `$CACHE_DIR/thumbjar/`. If you set `CACHE_DIR`, or cached that directory in CI, only for thumbjar, you can drop that too. The jar adds about 3.7 MB to the installed package, and its licences are in `vendor/u2/NOTICES.txt`.

- [#34](https://github.com/portabletext/thumbjar/pull/34) [`8e7f11c`](https://github.com/portabletext/thumbjar/commit/8e7f11c69b47343a67dc9bc89a4fc784c8ae8855) Thanks [@christianhg](https://github.com/christianhg)! - feat: `thumbjar run` boots the Android emulator and retries once when it fails as infrastructure

  `thumbjar run` picks its device: the one `ANDROID_SERIAL` names, else a running emulator of the `thumbjar` AVD, else it boots the `thumbjar` AVD and closes it when the run ends, whether the tests pass or fail, preparation fails or you press Ctrl-C. It never closes a device it did not boot. When it cannot boot, it says whether `emulator` is missing from `PATH` or the AVD does not exist, and how to create it.

  If you start the emulator yourself, set `ANDROID_SERIAL` or name its AVD `thumbjar`. With reactivecircus/android-emulator-runner, add `avd-name: thumbjar`.

  `thumbjar run` finds `adb` and the emulator in the Android SDK at `ANDROID_HOME` or `ANDROID_SDK_ROOT`, else `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux, and falls back to `PATH`. On Linux with no `DISPLAY` it boots the emulator without a window, and it turns the device's animations off after every boot.

  When the emulator never came up, adb lost it, or Gboard's Japanese setup failed or its dictionary never loaded, `thumbjar run` runs once more on a fresh emulator, also outside CI. A test failure on a working device is never retried. The first run's files move to `out/attempt-1/`, except `timing.txt`, `phases.log` and `emulator.log`, which hold both runs. When `out/` is a symlink, only `verdict.json`, `calls.jsonl` and `tests.jsonl` move, and the retry may overwrite the rest.

- [#88](https://github.com/portabletext/thumbjar/pull/88) [`1856d0f`](https://github.com/portabletext/thumbjar/commit/1856d0f55bb66d661f96e1aa5bac161f48d7339c) Thanks [@christianhg](https://github.com/christianhg)! - feat: `thumbjar run` drives the iOS Simulator

  `thumbjar run --device ios` runs your command against the iOS Simulator. It enables the keyboard, boots the simulator silently, opens Simulator.app, starts Appium, serves the page and runs your command, so booting the simulator and starting an Appium server by hand are no longer yours to do.

  ```sh
  npx thumbjar setup ios
  npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html -- vitest run tests/ios/ja-JP.test.ts
  ```

  It uses the `thumbjar` simulator and the Appium `thumbjar setup ios` installs, or a simulator of your own named in `THUMBJAR_IOS_UDID` and your own Appium answering on port 4723. It shuts down only a simulator it booted and stops only an Appium it started. `en-US` and `ja-JP` are the keyboards on iOS.

  Tests type with autocorrect and predictive text on, as on a phone, and fail before typing if the simulator does not turn them on. Safari's and iOS's one-time tips are closed before the first key, so a fresh simulator types into the field. A step whose keys reach the page as nothing fails naming those keys. The run waits up to 30 seconds for Safari's page and the first session waits out the WebDriverAgent build, so iOS tests get 25 minutes each: allow that in CI on a clean image.

  A run fails before any test types when iOS has rewritten the keyboard list after boot, naming both lists. The Japanese keyboard works on a simulator set to Japanese. See docs/ios.md.

- [#36](https://github.com/portabletext/thumbjar/pull/36) [`9cebcb8`](https://github.com/portabletext/thumbjar/commit/9cebcb85b35ead637b21adb947aa9057159f0523) Thanks [@christianhg](https://github.com/christianhg)! - feat: add `thumbjar setup` to get a host ready for Android or iOS

  `thumbjar setup android` gets macOS on Apple Silicon or Linux x86_64 ready to run the emulator, and `thumbjar setup ios` gets a Mac ready to run the iOS Simulator. Each prints what it checks and installs, and leaves anything already in place as it is, so a second run changes nothing.

  ```sh
  npx thumbjar setup android
  npx thumbjar setup android --with-kvm   # Linux CI only
  npx thumbjar setup ios
  ```

  Android: setup checks for Java 17 or later, the Android SDK command-line tools and `unzip`, and prints the command that installs any that is missing. It installs platform-tools, the pinned API 36 Google Play system image (about 1.9 GB) and emulator 37.2.12 once their archives match the pinned size and SHA-256, and creates the `thumbjar` AVD in `ANDROID_AVD_HOME`, else `ANDROID_USER_HOME/avd`, else `~/.android/avd`. An existing `thumbjar` AVD on another image stops setup with the command that deletes it; deleting it removes its data and snapshots. `sdkmanager` gets 30 minutes and `avdmanager` 2, and a call that hangs is stopped and named. Allow 128 minutes for the step in CI. On macOS, setup may ask you to accept the Android SDK ARM licence.

  On Linux, setup fails when `/dev/kvm` is missing or your user cannot open it, and prints the commands to fix it. `--with-kvm` runs them for you with `sudo -n`, as on GitHub's hosted Ubuntu runners, and does nothing on macOS.

  iOS: setup creates the `thumbjar` simulator on the newest iPhone and iOS runtime, and installs Appium and the XCUITest driver into `~/.thumbjar/appium`, leaving your own `~/.appium` alone. It needs a full Xcode, an iOS Simulator runtime and `webdriverio`. See docs/host.md.

- [#119](https://github.com/portabletext/thumbjar/pull/119) [`8e2259d`](https://github.com/portabletext/thumbjar/commit/8e2259dfa4768f9179306db93199e96d69df6ced) Thanks [@christianhg](https://github.com/christianhg)! - feat: make `vitest` an optional peer dependency

  Installing thumbjar no longer asks for `vitest`. Install it only if you use `thumbjar/vitest`.

### Patch Changes

- [#45](https://github.com/portabletext/thumbjar/pull/45) [`76d73c3`](https://github.com/portabletext/thumbjar/commit/76d73c3e81afae9bcdab5fb0838c1eec8e7ee8b9) Thanks [@christianhg](https://github.com/christianhg)! - fix: fail early, naming the fix, when Gboard's Japanese dictionary file stays broken

  Preparing for the Japanese keyboard no longer waits 360 seconds with a generic failure when Gboard logs `Failed to load data [Status::MMAP_FAILURE(4)]` for its `mozcdata-<version>.data` file and loads nothing in the 20 seconds after. It fails with a message that names the file and the fix: `adb shell pm clear com.google.android.inputmethod.latin`, then run again.

- [#43](https://github.com/portabletext/thumbjar/pull/43) [`aaf14b7`](https://github.com/portabletext/thumbjar/commit/aaf14b7cddaabb85a48d6ad167cd485887d0d7ed) Thanks [@christianhg](https://github.com/christianhg)! - fix: name the composing text when Gboard does not offer a compose step's candidate

  The error now says what the field held once the step's letters were typed, as in `Gboard did not offer the candidate '今日' in step 1 with 'みょう' composing, candidates [...]`, and the `typed` progress line says it too. A fault reading `with 'きょう' composing` means the letters went in right and the text changed afterwards; `with 'みょう' composing` means a letter tap landed on the wrong key.

- [#40](https://github.com/portabletext/thumbjar/pull/40) [`caba2d0`](https://github.com/portabletext/thumbjar/commit/caba2d0a50a69fdcfc13d19847ad5d223ff3809c) Thanks [@christianhg](https://github.com/christianhg)! - fix: switch Gboard back to English for an English run after a Japanese one

  Preparation leaves the emulator on the project’s Gboard language. An English run after a Japanese one checks that English is selected before it types.

- [#94](https://github.com/portabletext/thumbjar/pull/94) [`5685f0c`](https://github.com/portabletext/thumbjar/commit/5685f0c7b844ef372d517a97bae0b55cc0831537) Thanks [@christianhg](https://github.com/christianhg)! - fix: commit a half-typed Japanese word on iOS only when one is open

  On iOS, a Japanese `.space()` after `.keys` now taps Return only while the word is still being composed, instead of every time, so it no longer adds a line break after a word that is already committed.

- [#104](https://github.com/portabletext/thumbjar/pull/104) [`c309339`](https://github.com/portabletext/thumbjar/commit/c309339dabc9ca263a4edec996e78aadb219293c) Thanks [@christianhg](https://github.com/christianhg)! - fix: keep one iOS composition's events in one step

  Safari sometimes closes the composition a second time after a Japanese `.pick()` on iOS, with an empty `compositionend` that writes nothing. That extra end now stays with the step that picked the word instead of landing at the head of the next step's events, or in no step at all. An end that arrives after the run has finished recording is still missing from the run.

- [#68](https://github.com/portabletext/thumbjar/pull/68) [`caa44db`](https://github.com/portabletext/thumbjar/commit/caa44dbb756f6011bcbdb3755f0601a75b0a860c) Thanks [@christianhg](https://github.com/christianhg)! - fix: type with autocorrect and predictive text on in the iOS Simulator

  iOS tests type with autocorrect and predictive text on, as a person's phone does, so a misspelled word is corrected as it would be there. Before, WebDriverAgent turned both off whatever the session asked for. A test fails before it types if the simulator doesn't turn them on.

- [#84](https://github.com/portabletext/thumbjar/pull/84) [`2492413`](https://github.com/portabletext/thumbjar/commit/24924133707c8d07204c7776766fdfa91e2867d7) Thanks [@christianhg](https://github.com/christianhg)! - fix: skip an iOS case with the same note as Android, naming the keyboard

  A case the iOS keyboard cannot drive is now skipped with "The iOS keyboard cannot drive step …", the same note Android gives with "Gboard cannot drive step …". Before, the iOS note had no such opening.

- [#86](https://github.com/portabletext/thumbjar/pull/86) [`c0e246b`](https://github.com/portabletext/thumbjar/commit/c0e246bb371f870d592f913121a169ab5390f8df) Thanks [@christianhg](https://github.com/christianhg)! - fix: let the first iOS session wait out the WebDriverAgent launch

  The first iOS session on a fresh machine builds WebDriverAgent, which can take several minutes. thumbjar waits for it instead of starting a second session. iOS tests get 25 minutes each instead of 20, which `jarProject` applies for you. If your CI job runs iOS tests from a clean image, allow it at least 25 minutes per test.

- [#45](https://github.com/portabletext/thumbjar/pull/45) [`20cca97`](https://github.com/portabletext/thumbjar/commit/20cca971508fcb32501c277397943572e90bfb8d) Thanks [@christianhg](https://github.com/christianhg)! - fix: confirm the Japanese dictionary on a reused emulator by restarting Gboard

  `thumbjar run` for a Japanese test file no longer waits 360 seconds and fails with `Gboard's Japanese dictionary never loaded on this boot` on a `thumbjar` emulator that was already running, whose device log had dropped the earlier load. On such an emulator, when Japanese was already set up, preparation now force-stops Gboard, selects it again and raises it in Japanese, waits for the load Gboard logs after the restart, and checks that the restarted Gboard rebuilt its Japanese session after that load.

- [#41](https://github.com/portabletext/thumbjar/pull/41) [`44a2687`](https://github.com/portabletext/thumbjar/commit/44a2687cf9835bfaaa6a0a2aaad165f245a09200) Thanks [@christianhg](https://github.com/christianhg)! - fix: skip Japanese setup on an emulator that already has it

  Preparing for the Japanese keyboard no longer fails with `could not leave QWERTY as the only Japanese layout` on an emulator where an earlier run already set it up. When Gboard's only Japanese layout is already QWERTY, preparation leaves Gboard's settings alone and logs `JA_SETUP already set up` in `ja-setup.log`.

- [#42](https://github.com/portabletext/thumbjar/pull/42) [`f6c0197`](https://github.com/portabletext/thumbjar/commit/f6c0197d97ce6f7a2bf1f147e6a31c0dba380d2e) Thanks [@christianhg](https://github.com/christianhg)! - fix: stop `thumbjar run` crashing with `kill EPERM` after the tests pass on macOS

  On macOS a run whose tests passed could die with `Error: kill EPERM` right after they finished, exit with status 1 and leave the emulator it booted running. The run now closes the emulator and exits with the tests' status.

- [#46](https://github.com/portabletext/thumbjar/pull/46) [`fe4639d`](https://github.com/portabletext/thumbjar/commit/fe4639dab806fd54bb58c06031f0c97cf672ac39) Thanks [@christianhg](https://github.com/christianhg)! - fix: `thumbjar run` prints a short checklist in a terminal and keeps the full log in `out/`

  In a terminal, `thumbjar run` printed every `PHASE` line and all of preparation's output before Vitest's report. It now prints one coloured line per stage you wait on, the device, preparation and the test file, and writes preparation's output to `prepare.log` in `out/`. Failures are still printed in full: a failed preparation prints its reason and everything it wrote to `prepare.log`, and a failed run names the `out/` directory holding the detail. Output off a terminal, in CI and through a pipe, is unchanged.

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
