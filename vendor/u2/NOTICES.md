# Third-party notices for u2.jar

`u2.jar` is the APK that `build.sh` builds from [openatx/android-uiautomator-server-jar](https://github.com/openatx/android-uiautomator-server-jar) 0.4.1 (commit `1ebbe916835be9be298e619ffb859ddf157d09d1`) with `events.patch`. Upstream's own code, and the patch with it, is under the MIT licence in [`LICENSE`](LICENSE). The jar as a whole is not under one licence: it contains the components below, each under its own separate licence.

`build.sh` writes `NOTICES.txt` next to the jar, and the release publishes it with the jar. It holds what those licences require to go with the jar: upstream's MIT licence and copyright lines and the patch's copyright notice, the copyright lines of the Apache-2.0 source in upstream's modules, each library's licence and the licence and NOTICE files in its own artifact, the licence texts, and where JUnit's source is available under the EPL. `notices.sh` derives it from the build (the resolved `:app:debugRuntimeClasspath` through `notices.gradle`, the libraries' POMs and artifacts, and the source's headers), and fails the build if it cannot place a source file or library or has no text for a licence. `notices/` holds what the build does not: the Apache-2.0 and MPL-2.0 texts, the licences of the jsonrpc4j and SLF4J releases, whose artifacts ship none, base64's public-domain statement, JUnit's source statement, the Public Suffix List data in OkHttp (MPL-2.0), and scrcpy's copyright.

Upstream's `permission` module (`com.android.permission`, from [zhaozepeng/FloatWindowPermission](https://github.com/zhaozepeng/FloatWindowPermission)) has no known licence: its headers read "Copyright (C) 2016 Facishare Technology Co., Ltd. All Rights Reserved." and the origin repository has no licence file. `events.patch` removes it from the build, and `build.sh` checks that none of its classes are in the jar, so it is not listed below.

The lists below summarize `NOTICES.txt` from a local `build.sh` run of this patch. The `kotlin`, `junit`, `okhttp3` resource files and `LICENSE-junit.txt` in the jar belong to the libraries listed. Check them again when the upstream commit or `app/build.gradle` changes.

## Source copied into upstream's modules

| Upstream module                              | Origin                                                    | Licence                                                                |
| -------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------- |
| `uiautomator2` (`androidx.test.uiautomator`) | AndroidX UI Automator, The Android Open Source Project    | Apache-2.0 (file headers)                                              |
| `uicore` (`uiautomator`)                     | The Android Open Source Project                           | Apache-2.0 (file headers)                                              |
| `uicore` (`com.genymobile.scrcpy`)           | [Genymobile/scrcpy](https://github.com/Genymobile/scrcpy) | Apache-2.0 (the files carry no header, scrcpy's licence is Apache-2.0) |
| `uicore` (`mirror`, `proxy`, `utils`)        | openatx                                                   | MIT (no header, covered by upstream's `LICENSE`)                       |

## Maven artifacts

| Artifact                                           | Version | Licence                                                 |
| -------------------------------------------------- | ------- | ------------------------------------------------------- |
| `androidx.activity:activity`                       | 1.0.0   | Apache-2.0                                              |
| `androidx.annotation:annotation`                   | 1.4.0   | Apache-2.0                                              |
| `androidx.appcompat:appcompat`                     | 1.2.0   | Apache-2.0                                              |
| `androidx.appcompat:appcompat-resources`           | 1.2.0   | Apache-2.0                                              |
| `androidx.arch.core:core-common`                   | 2.1.0   | Apache-2.0                                              |
| `androidx.arch.core:core-runtime`                  | 2.0.0   | Apache-2.0                                              |
| `androidx.collection:collection`                   | 1.1.0   | Apache-2.0                                              |
| `androidx.core:core`                               | 1.3.0   | Apache-2.0                                              |
| `androidx.cursoradapter:cursoradapter`             | 1.0.0   | Apache-2.0                                              |
| `androidx.customview:customview`                   | 1.0.0   | Apache-2.0                                              |
| `androidx.drawerlayout:drawerlayout`               | 1.0.0   | Apache-2.0                                              |
| `androidx.fragment:fragment`                       | 1.1.0   | Apache-2.0                                              |
| `androidx.interpolator:interpolator`               | 1.0.0   | Apache-2.0                                              |
| `androidx.lifecycle:lifecycle-common`              | 2.1.0   | Apache-2.0                                              |
| `androidx.lifecycle:lifecycle-livedata`            | 2.0.0   | Apache-2.0                                              |
| `androidx.lifecycle:lifecycle-livedata-core`       | 2.0.0   | Apache-2.0                                              |
| `androidx.lifecycle:lifecycle-runtime`             | 2.1.0   | Apache-2.0                                              |
| `androidx.lifecycle:lifecycle-viewmodel`           | 2.1.0   | Apache-2.0                                              |
| `androidx.loader:loader`                           | 1.0.0   | Apache-2.0                                              |
| `androidx.savedstate:savedstate`                   | 1.0.0   | Apache-2.0                                              |
| `androidx.test:monitor`                            | 1.3.0   | Apache-2.0                                              |
| `androidx.test:rules`                              | 1.3.0   | Apache-2.0                                              |
| `androidx.test:runner`                             | 1.3.0   | Apache-2.0                                              |
| `androidx.tracing:tracing`                         | 1.1.0   | Apache-2.0                                              |
| `androidx.vectordrawable:vectordrawable`           | 1.1.0   | Apache-2.0                                              |
| `androidx.vectordrawable:vectordrawable-animated`  | 1.1.0   | Apache-2.0                                              |
| `androidx.versionedparcelable:versionedparcelable` | 1.1.0   | Apache-2.0                                              |
| `androidx.viewpager:viewpager`                     | 1.0.0   | Apache-2.0                                              |
| `com.fasterxml.jackson.core:jackson-annotations`   | 2.8.5   | Apache-2.0                                              |
| `com.fasterxml.jackson.core:jackson-core`          | 2.8.5   | Apache-2.0                                              |
| `com.fasterxml.jackson.core:jackson-databind`      | 2.8.5   | Apache-2.0                                              |
| `com.github.briandilley.jsonrpc4j:jsonrpc4j`       | 1.5.0   | MIT                                                     |
| `com.squareup.okhttp3:okhttp`                      | 3.11.0  | Apache-2.0, and MPL-2.0 for its Public Suffix List data |
| `com.squareup.okio:okio`                           | 1.14.0  | Apache-2.0                                              |
| `commons-cli:commons-cli`                          | 1.3.1   | Apache-2.0                                              |
| `commons-io:commons-io`                            | 2.6     | Apache-2.0                                              |
| `junit:junit`                                      | 4.12    | EPL-1.0                                                 |
| `net.iharder:base64`                               | 2.3.9   | Public domain                                           |
| `org.hamcrest:hamcrest-core`                       | 1.3     | BSD-3-Clause                                            |
| `org.jetbrains:annotations`                        | 13.0    | Apache-2.0                                              |
| `org.jetbrains.kotlin:kotlin-stdlib`               | 1.6.21  | Apache-2.0                                              |
| `org.jetbrains.kotlin:kotlin-stdlib-common`        | 1.6.21  | Apache-2.0                                              |
| `org.nanohttpd:nanohttpd`                          | 2.3.1   | BSD-3-Clause                                            |
| `org.slf4j:slf4j-api`                              | 1.7.22  | MIT                                                     |

`app/build.gradle` asks for Jackson 2.5.3, `androidx.annotation` 1.1.0 and older AndroidX versions. Gradle resolves the versions above, which are the ones in the jar.
