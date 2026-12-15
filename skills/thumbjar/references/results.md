# Reading a thumbjar run

`thumbjar run` empties `out/` under the working directory before starting. When `out/` is a symlink it keeps what the link points at and removes only `verdict.json`, `calls.jsonl` and `tests.jsonl` there. In CI, the uploaded artifact is that `out/`. Full docs at the installed version's tag: `docs/running.md` ("Artifacts", "verdict.json") and `docs/ci.md` ("Failures and flakes").

## Pass rule

Never report a test as passed without a `verdict.json` from this run whose entry for that test has `"outcome": "passed"` (or `"expected failure"` for a `test.fails` test). Missing `verdict.json`, missing entry, or missing `outcome` means the test did not pass; say which.

## What `out/` holds

Start with `verdict.json`, then `phases.log` and `timing.txt`.

| File                                                                                                                                        | Platform | What it holds                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verdict.json`                                                                                                                              | Both     | Per-test entries (`project`, `platform`, `file`, `name`, `outcome`, `reason`, `firstDivergingStep`, `taps`, `artifacts`) and `counts`.                                        |
| `calls.jsonl`, `tests.jsonl`                                                                                                                | Both     | One line per device call and one per test, which `verdict.json` is built from (`tests.jsonl` only under Vitest).                                                              |
| `timing.txt`                                                                                                                                | Both     | Per-attempt block: `BOOTED at`, `PREP FAILED: ...`, `PREP DICTIONARY_NOT_LOADED` (Android) / `PREP NO_SESSION` (iOS), `CHECKED skipped\|device\|lost at`, `DONE at`, `RETRY`. |
| `phases.log`                                                                                                                                | Both     | `PHASE` lines per stage, device checks and retry lines (`BOOT_RETRY`, `DEVICE_LOST_RETRY`, Android `GBOARD_SETUP_RETRY`/`DICTIONARY_RETRY`, iOS `NO_SESSION_RETRY`).          |
| `vitest.log`, `http.log`, `final.png`                                                                                                       | Both     | Your command's output, page server log, post-command screenshot.                                                                                                              |
| `prepare.log`                                                                                                                               | Both     | Preparation output in a terminal (printed to stdout off a terminal).                                                                                                          |
| `thumbjar-keys.json`                                                                                                                        | Both     | Keyboard map used by `.type(text)`.                                                                                                                                           |
| `thumbjar-session.json`                                                                                                                     | Both     | The device the run prepared, which every case reads: device, keyboard, page, key map, out directory.                                                                          |
| `attempt-1/`                                                                                                                                | Both     | First run's files after a whole-run retry; top-level `out/` holds the retry.                                                                                                  |
| `<project>/<test>/<n>/<test>.json`                                                                                                          | Both     | Per-call options, step records and result (plus `firstTap` on iOS).                                                                                                           |
| `<test>-keyboard.xml`, `<test>-fail.xml` (+ `.png`), `*-retry*`                                                                             | Android  | Per-call keyboard dump, failure dump and driver-retry artifacts.                                                                                                              |
| `<test>.xml`, `<test>.png`                                                                                                                  | iOS      | Per-call native hierarchy and screenshot captured when the session closes.                                                                                                    |
| `emulator.log`, `logcat*.txt`, `boot-logcat.txt`, `chrome-exit-info.txt`, `diagnose.txt`, `*-setup.log`, `ja-dictionary.log`, `en-warmup.*` | Android  | Emulator output, device logs and preparation diagnostics.                                                                                                                     |
| `sim.txt`, `appium.log`, `appium-stdio.log`                                                                                                 | iOS      | Simulator UDID/version/keyboards (`settled yes\|no`) and Appium server logs (when started by `run`).                                                                          |

There are no video recordings; use the screenshots and XML dumps.

## Classifying failures

- **Test failure (page bug):** `verdict.json` lists `"outcome": "failed"`. `reason` is the page exception or assertion message; `firstDivergingStep` (when present) shows the first step not `'done'`. Inspect `<project>/<test>/<n>/<test>.json` for each step's `keys`, `events` and `textAfter`. Report as a page or test failure; never rerun to mask it.
- **Case failure (mistake in the test):** `reason` starts `Malformed step`, which names a step that is not a step by its position and type. Fix that step and run again; it says nothing about the page.
- **Infrastructure failure (says nothing about the page):**
  - `verdict.json` lists `"outcome": "inconclusive"` (e.g., fault after input or repeated Android mistap), `"device offline"` (Android only: `adb` itself reported the device lost) or `"driver fault"` (fault before input, timeout/abort or incomplete call); or
  - a lost simulator: iOS never writes `"device offline"`, so a lost simulator shows as `driver fault` or `inconclusive` entries plus `CHECKED lost` in `timing.txt`, which `run` writes after a failed stage when `simctl` no longer lists the simulator as booted. Read `timing.txt` alongside the verdict before blaming the page; or
  - boot or preparation failed: `timing.txt` has `PREP FAILED: ...`, `PREP DICTIONARY_NOT_LOADED` (Android), `PREP NO_SESSION` (iOS), `CHECKED lost` or no `BOOTED` line (`verdict.json` may not exist).
  - After a retry (`RETRY` in `timing.txt`, `out/attempt-1/` present), top-level `out/verdict.json` is the authoritative result; `out/attempt-1/` is diagnostic only.
- **Did not run:** missing `out/`, stale `out/` from an older run, missing `verdict.json`, test missing `outcome`, or test skipped by `.run()` for unsupported steps. Report as **blocked** or **not run** with the reason.

## Quick reads

```sh
cat out/verdict.json
grep -E '^(PREP|CHECKED|RETRY|BOOTED|DONE)' out/timing.txt
cat out/phases.log
```

`verdict.json`'s `counts` keys are `passed`, `failed`, `expected failure`, `inconclusive`, `device offline` and `driver fault`.
