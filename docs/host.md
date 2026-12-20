# Host setup

Set up your machine once per platform with `thumbjar setup <android|ios>`. Both platforms require Node 24 or later.

| Requirement                   | Android (`thumbjar setup android`)                                                                                                               | iOS (`thumbjar setup ios`)                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Supported hosts               | macOS arm64 (Apple Silicon), Linux x86_64                                                                                                        | macOS                                                                                                          |
| Tools you install first       | Java 17+, Android SDK command-line tools (`sdkmanager`, `avdmanager`), `unzip`, `/dev/kvm` on Linux                                              | Full Xcode (not Command Line Tools), an iOS Simulator runtime, `webdriverio` peer dependency, `npm`            |
| What `setup` installs/creates | `platform-tools`, pinned emulator 37.2.12 (build `16428233`), pinned API 36 Google Play system image, `thumbjar` AVD, verifies packaged `u2.jar` | `thumbjar` iPhone simulator, Appium 4.0.0, XCUITest 13.1.3 and prebuilt WebDriverAgent in `~/.thumbjar/appium` |

Items already in place print `✓` and are left untouched, so re-running setup is safe.

## Android

```sh
npx thumbjar setup android
npx thumbjar setup android --with-kvm   # Linux only: install udev rule for /dev/kvm via sudo -n
```

### What setup checks first

Setup lists every missing prerequisite with its install command before stopping:

- **Java 17 or later**, needed by `sdkmanager` and `avdmanager` (uses `JAVA_HOME`, else `java` on `PATH`).
- **Android SDK command-line tools** (`sdkmanager`, `avdmanager`) in `cmdline-tools/latest/bin` inside the SDK, or on `PATH` when they belong to that SDK. `avdmanager` finds system images only in its own SDK; for Homebrew's `android-commandlinetools`, set `ANDROID_HOME` to `$(brew --prefix)/share/android-commandlinetools`.
- **`unzip`**, when installing the pinned emulator or system image.
- **On Linux, `/dev/kvm`** readable and writable by your user. See [KVM on Linux](#kvm-on-linux). On macOS, the emulator uses Hypervisor.framework and `--with-kvm` only prints a note.

### What setup installs

The SDK directory is `ANDROID_HOME`, else `ANDROID_SDK_ROOT`, else `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux. Setup installs in order:

1. **`platform-tools`** via `sdkmanager` (30-minute limit, including licence prompts).
2. **Pinned emulator 37.2.12 (build `16428233`)**, replacing any other emulator build in the SDK. See [The pinned emulator](#the-pinned-emulator).
3. **Pinned API 36 Google Play system image** (`google_apis_playstore`, revision 7; about 1.9 GB download, needs ~4.4 GB free while installing). If the licence is missing, setup runs `sdkmanager --licenses` (30-minute limit) before downloading. Verifies size and SHA-256 and replaces any other revision. A later `sdkmanager --update` can overwrite it; re-run setup to restore the pin.
4. **`thumbjar` AVD**: `pixel_6` profile, 4096 MB RAM, 4 cores, 512 MB VM heap, created in `ANDROID_AVD_HOME`, else `ANDROID_USER_HOME/avd`, else `~/.android/avd` (2-minute limit for `avdmanager`). Setup creates that directory and passes it as `ANDROID_AVD_HOME` so `XDG_CONFIG_HOME` does not redirect `avdmanager`. Note that this directory takes precedence over other AVD roots (`ANDROID_PREFS_ROOT`, `ANDROID_SDK_HOME`). An existing `thumbjar` AVD on another image or revision stops setup with the `avdmanager delete avd` command to remove it.
5. **Packaged `uiautomator2` server jar**, verified by SHA-256 against the pin (checked again before each install onto a device).

On a host outside macOS arm64 / Linux x86_64, install the Android SDK and an API 36 Play Store system image for your CPU (`arm64-v8a` or `x86_64`) and create the AVD manually:

```sh
avdmanager create avd --name thumbjar --package "system-images;android-36;google_apis_playstore;x86_64" --device pixel_6
```

### The pinned emulator

`thumbjar setup android` pins emulator 37.2.12, build `16428233` (emulator 37.2.13 crashes during guest process cleanup). Unless the SDK already has that build, setup streams the archive to a private file, verifies its size and SHA-256, unpacks it, swaps it into `$ANDROID_HOME/emulator` while holding the previous directory until the swap finishes, and registers it so `avdmanager` sees it. A later `sdkmanager --install emulator` can overwrite it; re-run setup to restore the pin.

The swap assumes one writer per SDK. If a job is killed mid-swap and `$ANDROID_HOME/emulator` is missing, restore `$ANDROID_HOME/.thumbjar-emulator-*/previous` to `$ANDROID_HOME/emulator`, or delete `.thumbjar-emulator-*` and re-run setup.

### KVM on Linux

When `/dev/kvm` is missing, enable hardware virtualization (nested virtualization on a VM) and load the `kvm` kernel module. When `/dev/kvm` exists but your user cannot open it, add your user to the `kvm` group and log in again, or on ephemeral machines such as GitHub's hosted Linux runners pass `--with-kvm`:

```sh
npx thumbjar setup android --with-kvm
```

`--with-kvm` prints and runs these commands with non-interactive `sudo -n`, allowing every user on the machine to open `/dev/kvm`:

```sh
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo -n tee /etc/udev/rules.d/99-kvm4all.rules
sudo -n udevadm control --reload-rules
sudo -n udevadm trigger --name-match=kvm
```

Without `--with-kvm`, setup never runs `sudo`. If `sudo` needs a password or is missing, or `/dev/kvm` is still unusable 5 seconds later, setup fails and prints the commands to run yourself.

### macOS notes for Android

On Apple Silicon, `thumbjar run` starts the emulator with `-gpu swiftshader_indirect` (pass it yourself when starting an emulator manually). Gboard's language download may need a proxy for QUIC on some networks.

## iOS

```sh
npm install --save-dev webdriverio
npx thumbjar setup ios
```

`thumbjar setup ios` runs on macOS only (and does not accept `--with-kvm`).

### What setup checks first

Setup lists every missing prerequisite with its install command before stopping:

- **Full Xcode** (`xcode-select -p` must point to an install containing `Simulator.app`, not Command Line Tools). Select it with `sudo xcode-select -s /Applications/Xcode.app`.
- **An installed iOS Simulator runtime** via `xcrun simctl list runtimes available -j`. Install one with `xcodebuild -downloadPlatform iOS`.
- **`webdriverio`** (optional peer dependency), resolvable from your project (`npm install --save-dev webdriverio`).
- **`npm`** on `PATH`, when Appium or the XCUITest driver needs installing.

### What setup installs

1. **`thumbjar` simulator**: created on the newest plain iPhone device type supported by the newest installed iOS runtime. An existing usable `thumbjar` simulator is kept as it is. A `thumbjar` simulator whose runtime is missing or that is not an iPhone stops setup with its UDID and the `xcrun simctl delete <udid>` command to remove it; setup never deletes simulators itself.

   `npx thumbjar setup ios --tablet` also creates or checks `thumbjar-tablet`. For a new simulator, the newest iOS runtime must support an iPad Pro 11-inch. Setup picks the newest such generation, never a different iPad. Use `--form tablet` with `en-US` in portrait; a landscape simulator is refused. The default is `--form phone`; `--form` is iOS-only. `THUMBJAR_IOS_UDID` must match that form. Run one simulator at a time. The exact model appears in `ranOn.model`.

2. **Appium 4.0.0 and XCUITest driver 13.1.3** installed under `~/.thumbjar/appium` (with `APPIUM_HOME=~/.thumbjar/appium/home`), leaving your own `~/.appium` untouched.
3. **Appium's prebuilt WebDriverAgent** for the installed driver's `appium-webdriveragent` version and the Mac's simulator architecture (`arm64` or `x86_64`). Setup checks the bundle identifier, executable, architecture and iOS Simulator platform before keeping the app in `~/.thumbjar/appium/wda/<version>-<arch>/`. It reuses a valid copy. Setup refuses to download when Node runs as a different architecture than the Mac (for example x64 Node under Rosetta on an Apple silicon Mac), so install a native Node for the Mac and rerun `thumbjar setup ios`.

Allow network access to npm for installs and GitHub Releases for the runner. The current runner is about 6 MB to download and 19 MB unpacked. Allow space for both during setup and one unpacked copy per version and architecture afterwards. If the download or validation fails, setup exits with an error. Fix the reported problem and rerun `thumbjar setup ios`. Rerun it after upgrades or if you delete the runner.

Setup boots no simulator and enables no keyboard. `thumbjar run` handles both and starts that Appium server automatically when nothing answers on port 4723 (see [running.md](running.md#the-device)).

## Keyboards

Pass a regional BCP-47 tag to `thumbjar run --keyboard` (`en-US`, `ja-JP`, `ru-RU`, … on Android; `en-US` or `ja-JP` on iOS), and the same tag to `jarProject`'s `keyboard` so the project's tests say which keyboard they are written for. `thumbjar run` enables that keyboard automatically on both platforms (Gboard language/layout on Android; simulator preferences on iOS).
