# Reading a thumbjar run

`thumbjar run` empties `out/` under the Vitest root at the start of the run, so `out/` holds that run's files only, unless `out/` is a symlink, which it leaves in place. In CI, the uploaded artifact is that `out/`. Full docs: `docs/running.md` ("Artifacts", "verdict.json") and `docs/ci.md` ("Failures and flakes") in the thumbjar repo at the installed version's tag.

## The rule

Never report a test as passed without a `verdict.json` from this run whose entry for that test says `"outcome": "passed"` (or `"expected failure"` for a `test.fails` test). No `verdict.json`, no entry, or an entry without `outcome` means the test did not pass. Say which.

## What out/ holds

Start with `verdict.json`. Then `phases.log` and `timing.txt`.

| File                                                                                   | What it is                                                                                                                                                  |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verdict.json`                                                                         | One entry per test: `project`, `platform`, `file`, `name`, `outcome`, `reason`, `firstDivergingStep`, `taps`, `artifacts`. `counts` totals the outcomes.    |
| `timing.txt`                                                                           | One block per emulator run: `BOOTED at`, `PREP FAILED: <reason>`, `PREP DICTIONARY_NOT_LOADED`, `CHECKED skipped\|device\|lost at`, `DONE at`, and `RETRY`. |
| `phases.log`                                                                           | A `PHASE` line per stage, the retry lines (`BOOT_RETRY`, `DEVICE_LOST_RETRY`, `GBOARD_SETUP_RETRY`, `DICTIONARY_RETRY`) and the device check.               |
| `vitest.log`                                                                           | The test output.                                                                                                                                            |
| `prepare.log`                                                                          | Preparation's output, written only in a terminal; off a terminal, as in CI, it is in the step's output.                                                     |
| `diagnose.txt`, `gboard-setup.log`, `ja-setup.log`, `ja-dictionary.log`, `en-warmup.*` | Preparation's diagnostics.                                                                                                                                  |
| `emulator.log`                                                                         | The emulator's output, when `run` booted it.                                                                                                                |
| `logcat.txt`, `boot-logcat.txt`, `logcat-crash.txt`                                    | Device logs; `logcat.txt` starts at the test stage.                                                                                                         |
| `chrome-exit-info.txt`, `final.png`                                                    | Collected after the test stage.                                                                                                                             |
| `http.log`                                                                             | The page server's requests.                                                                                                                                 |
| `<project>/<test>/<n>/`                                                                | One directory per `jar(context).run()`, numbered from 1, such as `ja-JP/kyou-converts-to/1/`.                                                               |
| `<test>.json`                                                                          | In the run's directory: the options, step records and result. `<test>` is the test name in lowercase with dashes.                                           |
| `<test>-keyboard.xml` and its screenshot                                               | The keyboard after loading.                                                                                                                                 |
| `<test>-fail.xml` and its screenshot                                                   | The screen after a failed attempt.                                                                                                                          |
| `*-retry*`                                                                             | Artifacts of a driver retry within one `jar(context).run()`.                                                                                                |
| `attempt-1/`                                                                           | The first run's files when `thumbjar run` retried on a fresh emulator; the retry's files are in `out/`.                                                     |

There are no video recordings: the visual record is the screenshots and the XML dumps of the screen.

## Which kind of failure

**Test failure (a result about the page).** `verdict.json` has the test with `"outcome": "failed"`. `reason` is the page's exception or the assertion's message, and `firstDivergingStep`, when present, names the first step that did not end `done`; it is absent when every step was typed and only the assertion failed. Read `<test>.json` in each of the test's `<project>/<test>/<n>/` directories for each step's `keys`, `events` and `textAfter`. Report it as a failure of the page or the test; it is never retried, and rerunning to get a pass hides it.

**Infrastructure failure (the run happened, the result says nothing about the page).** Either:

- an entry with `"outcome": "inconclusive"` (for example a repeated mistap, or a driver fault after input had started), `"device offline"` (adb lost the device) or `"driver fault"` (the driver faulted, was aborted, or was still driving when the call ended); `reason` is the driver's; or
- preparation or boot failed: `timing.txt` has `PREP FAILED: ...` or `PREP DICTIONARY_NOT_LOADED`, or no `BOOTED` line on a run that should have booted, or `CHECKED lost`. There may be no `verdict.json` at all.

Report these as infrastructure, with the reason, not as page bugs and not as passes. If `run` already retried (`RETRY` in `timing.txt`, `out/attempt-1/` exists), the result is the top-level `out/verdict.json` of the retry; `out/attempt-1/` is the first attempt, for diagnosis only. If the retry has no `verdict.json`, the test did not run; the first attempt's verdict does not stand in for it.

**A run that never happened.** No `out/`, an `out/` left from an earlier run (its files older than the run you started, or `verdict.json` without the file you ran), no `verdict.json`, or a test with no `outcome`. Also a test Vitest skipped: `jar(context).run()` skips a test whose steps it cannot drive, with a note naming each step. Report these as not run or blocked, with what is missing.

## Quick reads

```sh
cat out/verdict.json
grep -E '^(PREP|CHECKED|RETRY|BOOTED|DONE)' out/timing.txt
cat out/phases.log
```

`verdict.json`'s `counts` keys are `passed`, `failed`, `expected failure`, `inconclusive`, `device offline` and `driver fault`. A test in no count did not run.
