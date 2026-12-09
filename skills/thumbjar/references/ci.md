# thumbjar in CI

## The workflow

In GitHub Actions, thumbjar runs as plain steps. There is no thumbjar action. Android runs on `ubuntu-latest`:

```yaml
- run: npx thumbjar setup android --with-kvm
- run: npx thumbjar run tests/ja-JP.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar, path: out/}
```

A project with `device: 'ios'` runs the same three steps on `macos-15`, with the Xcode choice before them:

```yaml
- run: sudo xcode-select -s /Applications/Xcode_16.4.app/Contents/Developer
- run: npx thumbjar setup ios
- run: npx thumbjar run tests/ios/ja-JP.test.ts
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar-ios, path: out/}
```

The image carries several Xcodes, and the one `xcode-select -p` names is not always the one you want the Simulator and WebDriverAgent built against. `thumbjar setup ios` needs no `sudo` and no KVM rule, and it downloads Appium and the XCUITest driver rather than a 1.9 GB system image, so it takes minutes, not the tens Android's setup can take. It needs the `webdriverio` peer dependency, so your install step has to bring that in. The first session on a runner builds WebDriverAgent, which has taken over seven minutes; that is inside the first test's own 1500-second timeout. Keep an iOS file to three tests: more does not fit `thumbjar run`'s 195-minute deadline.

Before these steps, on both platforms: checkout, Node 24, the install that brings in `thumbjar`, and the build that writes the device project's page. One run step runs one file; run several files as a matrix with one artifact name each. When the package is in a subdirectory, give the setup and run steps its `working-directory` and upload `<directory>/out/`. `out/` is under the Vitest root, so a config that sets `root` moves it; upload that directory instead.

If you set `timeout-minutes`, give the run step 200 on either platform for any test file, the retry included; `thumbjar run` stops itself after 195 minutes, so it says why it ended before the step's timeout. Both runs share that time, so a retry late in a long run can be cut short, and `RUN TIMED OUT` then says why the first run failed. For the full workflow, the KVM rule, the pinned emulator, the iOS steps and the setup and job timeouts, follow `docs/ci.md` in the thumbjar repo at the installed version's tag.

When a job fails, download the artifact and read it as in [results.md](results.md).

## When this host can't run the emulator

Agent sandboxes and containers usually have no `/dev/kvm` and no way to get one, some hosts have no Android SDK route at all, and no host but a Mac runs the iOS Simulator. Then the only place the test can run is the project's CI. Don't try to emulate without KVM, and don't report the test as passed or as "should pass".

1. **Ask the user first.** Dispatching CI means pushing a branch to their remote and spending runner time. Say which branch you'd push and which workflow you'd dispatch. Don't push without a yes.
2. **Find the workflow.** Look in `.github/workflows/` for one that runs `thumbjar run` and has `workflow_dispatch:` in its `on:`. If none has `workflow_dispatch`, ask the user whether to add it or whether a pushed branch (or a pull request) triggers it; don't edit workflows without asking.
3. **Check `gh`.** `gh auth status` must succeed for the repo. If it doesn't, stop.
4. **Push and dispatch:**

   ```sh
   git push -u origin HEAD
   since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
   gh workflow run <workflow file or name> --ref "$(git branch --show-current)"
   gh run list --workflow <workflow file or name> --event workflow_dispatch \
     --commit "$(git rev-parse HEAD)" --created ">=$since" \
     --json databaseId,headSha,event,createdAt,status
   ```

   Take the run this lists: a `workflow_dispatch` run of the commit you pushed, created after you dispatched. An older dispatch or a push-triggered run of the same commit is not yours. A run may take a few seconds to appear; list again if it's empty.

5. **Follow it:**

   ```sh
   gh run watch <run-id> --exit-status
   gh run view <run-id> --log-failed
   ```

   Runs take tens of minutes. Watch in the background, or poll `gh run view <run-id> --json status,conclusion`.

6. **Download `out/`:**

   ```sh
   gh run download <run-id> --dir /tmp/thumbjar-<run-id>
   ```

   Find `verdict.json` under that directory (`find /tmp/thumbjar-<run-id> -name verdict.json -not -path "*/attempt-1/*"`); with several artifacts, each is in a directory named after it. The top-level one is the result; `attempt-1/verdict.json` is the first attempt before a retry, for diagnosis only. Read it, as in [results.md](results.md). The artifact is uploaded with `if: always()`, so a failed run still has one if the workflow has that step.

## Blocked, not passed

Report the test as **blocked**, with the reason, when:

- the user says no to pushing;
- there is no workflow that runs `thumbjar run`, or none you can trigger for that commit;
- `gh` is missing or not authenticated, or the dispatch fails;
- the run finished without an artifact, or the artifact has no `verdict.json`, or `verdict.json` has no entry for the test.

A green workflow run is not a pass either. The pass is the test's entry in the downloaded `verdict.json` with `"outcome": "passed"`.
