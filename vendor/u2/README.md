# u2.jar

thumbjar drives Android through the uiautomator2 server from [openatx/android-uiautomator-server-jar](https://github.com/openatx/android-uiautomator-server-jar). This directory builds that server at upstream's 0.4.1 tag with one patch, and `.github/workflows/u2-jar.yml` publishes the result as a release asset of this repository. `src/device/u2-jar.json` pins the asset that thumbjar downloads by its URL and sha256.

- `events.patch`: the change to upstream. It also drops upstream's `permission` module (see below).
- `build.sh`: clones the tag, checks its commit, applies the patch, runs the patch's JUnit tests, builds the jar and compares it with upstream's own 0.4.1 `u2.jar`: the same entries and signing certificate, without the `permission` module's classes. It fails if Gradle resolves other runtime dependencies than the ones `NOTICES.txt` lists, and copies `NOTICES.txt` next to the jar.
- `checks.sh`: the archive and dependency checks `build.sh` runs. `checks.test.sh` runs them against failing readers and stub lists, and the unit tests run it.
- `notices.gradle`: prints the external modules on `:app:debugRuntimeClasspath`, the classpath that ends up in the jar, for the dependency check.
- `LICENSE`: upstream's MIT licence, which covers the patch too.
- `NOTICES.txt`: the licences and notices of everything in the jar, published with it, and at its end the runtime dependencies they cover. It is reviewed by hand, not generated.

## What the patch adds

Two JSON-RPC methods, so a client can wait for a keyboard's accessibility events instead of polling the hierarchy:

- `armEvents(pkg)` drops what was recorded and starts recording `pkg`'s `TYPE_WINDOW_CONTENT_CHANGED` and `TYPE_VIEW_*` events, and every `TYPE_WINDOWS_CHANGED` event, into a ring of the newest 512. It returns a token.
- `awaitEvents(token, afterSeq, timeoutMs)` returns `[seq, events]` as soon as an event numbered above `afterSeq` was recorded, or `[seq, []]` after `timeoutMs`. Each event is `[seq, type, eventTime, received]`, both times in `SystemClock.uptimeMillis`. A token from before the last `armEvents`, or from a server that has since restarted, throws.

The recording happens in the server's existing accessibility listener, next to upstream's toast handling. The ring is `EventRing` and its tests are `EventRingTest`. `TYPE_WINDOWS_CHANGED` is system-wide and arrives with no package name, so it is recorded whatever its package. Other events with no package name never match `pkg`.

## What the patch removes

Upstream's `permission` module (`com.android.permission`, copied from [zhaozepeng/FloatWindowPermission](https://github.com/zhaozepeng/FloatWindowPermission)) has no known licence: its headers read "Copyright (C) 2016 Facishare Technology Co., Ltd. All Rights Reserved." and the origin repository has no licence file. At `1ebbe916` it is only listed in `settings.gradle` and as an `app` dependency. No class outside the module refers to it, so no RPC and nothing in the server's startup uses it. The patch drops both lines, and the module's code no longer ends up in the jar. If a new upstream version starts calling it, the build fails to compile.

## Bumping upstream

1. Clone upstream at the new tag and apply `events.patch` (`git apply --3way` helps). Fix conflicts, then write the new patch with `git add -N` on the new files and `git diff > events.patch`.
2. In `upstream.sh`, set `UPSTREAM_TAG` and `UPSTREAM_COMMIT`. The workflow only accepts release tags for that `UPSTREAM_TAG`. In `build.sh`, set `UPSTREAM_JAR_SHA256` for upstream's own release of the tag. If the wrapper's Gradle version changed, set `GRADLE_DISTRIBUTION_SHA256` from `services.gradle.org`, and if the build tools did, `BUILD_TOOLS`. If upstream's `release.yml` publishes something other than `app-debug.apk` as `u2.jar`, change what `build.sh` copies and compares. 0.5.0 already does: it publishes `u2.apk` with another entry point, which also needs a client change in `src/device/u2.ts`.
3. If upstream's JDK changed, update `JDK_URL` and `JDK_SHA256` in the workflow.
4. Update `NOTICES.txt` for the new upstream source and for the dependencies `build.sh` reports as added or removed, including its "Runtime dependencies" list, then run `build.sh` locally until it passes. If the new tag has no `permission` module, drop its removal from the patch and its check from `build.sh`.

## Building locally

Needs JDK 17 and an Android SDK with its licences accepted (`sdkmanager --licenses`). Gradle installs the build tools and platform it needs into the SDK.

```sh
JAVA_HOME=/path/to/jdk-17 ANDROID_HOME=/path/to/sdk vendor/u2/build.sh out/u2.jar
```

This writes `out/u2.jar` and `out/NOTICES.txt`.

`GRADLE_USER_HOME` and `U2_WORK_DIR` (where the clone goes, default a temporary directory) move the rest of the build's files.

## Publishing

1. Merge the change to `vendor/u2` first, so the release is built from a commit on `main`.
2. Run the "u2.jar" workflow from `main` with the next unused tag: `u2-<upstream version>-events.<n>`, `n` counting up from 1 for each published build of that upstream version. A tag that already exists fails the run. A published jar is never replaced, because thumbjar versions already released pin its hash.
3. In `src/device/u2-jar.json`, set `url` to the release asset, `sha256` from `u2.jar.sha256`, `upstreamCommit` to `UPSTREAM_COMMIT` in `upstream.sh`, and `patchSha256` to the sha256 of `events.patch` (the release notes give both hashes). The unit tests fail while `patchSha256` and `events.patch` disagree.
4. Release that change with a changeset, after the nightly device run passes with the new jar.

The hash pins the published file. Two local builds of the same patch gave the same bytes, but nothing checks that a CI build matches a local one, so the published file is the reference. The workflow's `timeout-minutes` are backstops for this workflow alone. They are not part of `src/device/budget.ts`, since no thumbjar command builds the jar.
