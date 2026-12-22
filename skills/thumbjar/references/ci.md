# thumbjar in CI

Full docs at the installed version's tag: `docs/ci.md` (complete workflows, KVM rule, pinned emulator, setup/job timeouts and time budgets).

## Workflow steps

The upload steps below include every `*.timeline.jsonl` under `out/`. Before enabling `timeline: true`, use non-sensitive test data or exclude the recordings from uploads. They can contain typed text, markup and editor state.

In GitHub Actions, run thumbjar as plain steps on `ubuntu-latest` (Android) and `macos-15` (iOS) after checkout, Node 24, dependency install and building the test page:

```yaml
# Android (runs-on: ubuntu-latest)
- run: npx thumbjar setup android --with-kvm
  timeout-minutes: 128
- run: >-
    npx thumbjar run --device android --keyboard ja-JP --page dist/index.html
    -- vitest run tests/android/ja-JP.test.ts
  timeout-minutes: 200
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar-android, path: out/}

# iOS (runs-on: macos-15)
- run: sudo xcode-select -s /Applications/Xcode_16.4.app/Contents/Developer
- run: npx thumbjar setup ios
  timeout-minutes: 117
- run: >-
    npx thumbjar run --device ios --keyboard ja-JP --page dist/index.html
    -- vitest run tests/ios/ja-JP.test.ts
  timeout-minutes: 200
- if: always()
  uses: actions/upload-artifact@v7
  with: {name: thumbjar-ios, path: out/}
```

One `thumbjar run` step prepares one device for one keyboard; use a matrix with distinct artifact names for several keyboards. The command after `--` can run as many files as you like. If the package lives in a subdirectory, pass `working-directory` and upload `<directory>/out/`. `thumbjar run` enforces its own 195-minute ceiling so it exits cleanly before the 200-minute step timeout.

## Dispatching CI when this host cannot run the device

Containers and sandboxes typically lack `/dev/kvm` or the Android SDK (for Android), and non-macOS hosts cannot run the iOS Simulator (for iOS). Do not emulate without KVM and do not report untested changes as passing.

1. **Ask the user first.** Pushing a branch and dispatching CI spends runner time; state the branch and workflow and wait for approval.
2. **Find the workflow.** Look in `.github/workflows/` for a workflow running `thumbjar run` for the target platform with `workflow_dispatch:` in `on:`. If none has `workflow_dispatch`, ask the user before editing any workflow.
3. **Check `gh`.** `gh auth status` must succeed for the repo; otherwise stop and report blocked.
4. **Push and dispatch:**

   ```sh
   git push -u origin HEAD
   since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
   gh workflow run <workflow file or name> --ref "$(git branch --show-current)"
   gh run list --workflow <workflow file or name> --event workflow_dispatch \
     --commit "$(git rev-parse HEAD)" --created ">=$since" \
     --json databaseId,headSha,event,createdAt,status
   ```

   Match the `workflow_dispatch` run for your pushed commit created at or after `$since` (retry listing after a few seconds if empty).

5. **Follow the run:**

   ```sh
   gh run watch <run-id> --exit-status
   gh run view <run-id> --log-failed
   ```

   Runs take tens of minutes; watch in the background or poll `gh run view <run-id> --json status,conclusion`.

6. **Download and read `out/`:**

   ```sh
   gh run download <run-id> --dir /tmp/thumbjar-<run-id>
   find /tmp/thumbjar-<run-id> -name verdict.json -not -path "*/attempt-1/*"
   ```

   Read the top-level `verdict.json` per artifact (never `attempt-1/verdict.json`, which is diagnostic only) as in [results.md](results.md).

## Blocked, not passed

Report the test as **blocked**, with the reason, if the user declines pushing, no runnable workflow exists for that platform, `gh` is missing or unauthenticated, dispatch fails, or the downloaded artifact lacks `verdict.json` or an entry for the test. A green workflow run alone is never a pass.
