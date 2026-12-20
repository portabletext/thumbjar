---
'thumbjar': patch
---

fix: record what the iOS key-map page saw when the keyboard never appears

When both keyboard waits expire, `thumbjar run` saves the page's event reports alongside the timing of both taps in `out/ios-key-map-events.json`. If the file can't be written, the run logs why and keeps the original keyboard failure. This works with every WebdriverIO version thumbjar supports, including 9.27 to 9.32, which report the expired wait without an error code.
