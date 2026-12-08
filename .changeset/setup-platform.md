---
'thumbjar': major
---

feat!: `thumbjar setup` takes the platform, and `thumbjar setup ios` prepares the simulator and Appium

`thumbjar setup` now needs the platform you test on. Change `thumbjar setup` to `thumbjar setup android`, and `thumbjar setup --with-kvm` to `thumbjar setup android --with-kvm`, wherever you run it, CI steps included. `thumbjar setup android` does what `thumbjar setup` did.

```sh
npx thumbjar setup android
npx thumbjar setup android --with-kvm   # Linux CI only
npx thumbjar setup ios
```

`thumbjar setup ios` gets a Mac ready to run an iOS project: it creates the `thumbjar` simulator and installs Appium and the XCUITest driver into `~/.thumbjar/appium`, leaving your own `~/.appium` untouched. See [docs/ios.md](https://github.com/portabletext/thumbjar/blob/main/docs/ios.md#thumbjar-setup-ios) for what it needs and how to boot the simulator and start that Appium.
