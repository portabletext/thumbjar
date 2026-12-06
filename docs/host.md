# Host setup

thumbjar runs on Linux and macOS.

## What to install

- Node 24 or later.
- The Android SDK, with its `platform-tools` (`adb`) and `emulator` packages. `thumbjar run` finds them in the SDK at `ANDROID_HOME` or `ANDROID_SDK_ROOT`, by default `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux, else on your `PATH`. Tests you run with Vitest yourself call `adb` from your `PATH`.
- An API 36 Play Store system image. Play Store images come with Chrome and Gboard.

`thumbjar run` uses the device `ANDROID_SERIAL` names, else a running `thumbjar` AVD, else boots the `thumbjar` AVD and closes it when the run ends. On macOS arm64 and Linux x86_64, [`thumbjar setup`](#thumbjar-setup) installs the emulator and image and creates the AVD. On another host, create it once yourself from the API 36 Play Store image, for example:

```sh
avdmanager create avd --name thumbjar --package "system-images;android-36;google_apis_playstore;x86_64" --device pixel_6
```

Use the image for your CPU, `arm64-v8a` or `x86_64`. See [running.md](running.md#the-device).

## thumbjar setup

```sh
npx thumbjar setup
npx thumbjar setup --api 35
npx thumbjar setup --with-kvm
```

On macOS on Apple Silicon (arm64) and Linux x86_64, `thumbjar setup` installs what the emulator needs into the Android SDK and creates the `thumbjar` AVD. It fails on any other host.

First it checks for what it does not install, and lists everything missing with the command that installs it:

- Java 17 or later, which `sdkmanager` and `avdmanager` need. It runs the Java in `JAVA_HOME`, or else `java` on your `PATH`.
- The Android SDK command-line tools, `sdkmanager` and `avdmanager`, from `cmdline-tools/latest/bin` in the SDK, or else from your `PATH` when they belong to that SDK. `avdmanager` finds system images only in its own SDK, so setup fails when the ones on your `PATH` belong to another. Homebrew's `android-commandlinetools` keeps its SDK in `$(brew --prefix)/share/android-commandlinetools`: to use it, set `ANDROID_HOME` to that directory.
- `unzip`, which setup uses when it needs to install the pinned emulator or system image.
- On Linux, a `/dev/kvm` this user can read and write, which the emulator needs. When it exists but this user cannot open it, setup prints the commands that let every user open it with a udev rule, or run setup with `--with-kvm` to have it run them with `sudo -n`, see [KVM](#kvm). On macOS the emulator uses Hypervisor.framework, so setup checks nothing, and `--with-kvm` only prints a note.

The SDK is `ANDROID_HOME`, else `ANDROID_SDK_ROOT`, else `~/Library/Android/sdk` on macOS and `~/Android/Sdk` on Linux. Then it installs, in this order:

1. Platform-tools via `sdkmanager`, which can prompt for license acceptance. Setup gives this step 30 minutes, including license prompts.
2. Emulator 37.2.12, build `16428233`, the build this thumbjar release [pins](ci.md#the-pinned-emulator), once its archive's size and SHA-256 match the pin, and setup then checks the SDK's emulator names that build. It replaces any other emulator build in the SDK, and setup registers it with the SDK as `emulator` 37.2.12 so `avdmanager` can create AVDs on it. A later `sdkmanager --install emulator` sees a newer emulator and replaces it; run setup again to put the pinned build back.
3. The pinned Google Play system image for your host and API level. Use `--api 34`, `--api 35` or `--api 36` (the default). If the image licence is missing from the SDK, setup runs `sdkmanager --licenses` and gives you 30 minutes to respond. Setup starts the download only after the licence has been accepted. The image download is 1.5–1.9 GB. Setup checks the archive’s size and SHA-256, then replaces any other revision for that API and host. When replacing an image, allow about 4.4 GB of free space on the SDK volume for the download and extracted files, or about 6.8 GB total including the existing image. A later `sdkmanager --update` can replace the pinned image. Run setup again to put the pinned image back.
4. The `thumbjar` AVD: the `pixel_6` profile on that image, with 4096 MB of RAM, 4 cores and a 512 MB heap. It goes where thumbjar puts it: `ANDROID_AVD_HOME`, else `avd` in `ANDROID_USER_HOME`, else `~/.android/avd`. Setup creates that directory and gives it to `avdmanager` as `ANDROID_AVD_HOME`, and `thumbjar run` gives the emulator the same, so a `XDG_CONFIG_HOME`, which leads some `avdmanager` builds to `$XDG_CONFIG_HOME/.android/avd`, changes nothing. This is thumbjar's rule, not the emulator's: the emulator passes over an `ANDROID_AVD_HOME` that is not an existing directory and looks in other folders, such as under `ANDROID_PREFS_ROOT` or `ANDROID_SDK_HOME`, so once setup has created the directory, an AVD the emulator found in one of those before is no longer the one `thumbjar run` boots. Setup gives `avdmanager` 2 minutes to create the AVD. If it runs out of time, setup stops it and every process it started.

5. The uiautomator2 server jar, which the driver installs on the device, into the package's cache, `node_modules/.cache/thumbjar/u2.jar` or `$CACHE_DIR/thumbjar/u2.jar`, once its SHA-256 matches the pin. Setup tries the download three times, 15 seconds apart, each bounded at 45 seconds. The driver fetches the jar itself on first use when setup has not, so a run on a device you set up yourself still works.

Each item already in place prints `✓` and is left as it is, so running it again changes nothing. An existing `thumbjar` AVD on another image is not changed: setup fails and tells you to delete it with `ANDROID_AVD_HOME=<that directory> avdmanager delete avd --name thumbjar` and run setup again.

## Linux

On Linux x86_64, use an x86_64 emulator image. The emulator needs KVM: `/dev/kvm` must exist and be readable and writable by your user.

### KVM

When `/dev/kvm` is missing, turn on hardware virtualization, nested virtualization on a VM, and load the `kvm` kernel module. When it exists but your user cannot open it, either add your user to the `kvm` group and log in again, or let every user open it, as GitHub's hosted runners need, with:

```sh
npx thumbjar setup --with-kvm
```

That installs this udev rule with non-interactive `sudo -n`, reloads udev's rules, triggers the rule for `/dev/kvm` and checks again, printing the commands before it runs them:

```sh
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --name-match=kvm
```

When sudo needs a password or is missing, or `/dev/kvm` is still not usable 5 seconds later, setup fails and prints the commands to run yourself. Without `--with-kvm`, setup never runs sudo. See [ci.md](ci.md#kvm) for CI.

## macOS

On Apple Silicon, use an ARM64 image. `thumbjar run` starts the emulator with `-gpu swiftshader_indirect` there; pass it yourself when you start one.

Gboard's language download may need a proxy for QUIC on macOS.

## Keyboards

The `keyboard` in `deviceProject` is `'ja'` for Gboard's Japanese QWERTY layout or `'en'` for English. `thumbjar run` adds the Japanese layout for you.
