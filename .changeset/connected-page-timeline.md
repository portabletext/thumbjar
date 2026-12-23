---
'thumbjar': minor
---

feat: record page events and step boundaries in `*.timeline.jsonl` files

To compare the field with your editor's model on Android or iOS, pass `timeline: true` to `connectJar` and rebuild the page with the same version of `thumbjar/page` as your driver. Recording is off by default. Pages built before this option was available write no timeline. Recording makes extra synchronous calls to `getText()` and `getState()`, which can affect timing. If a getter throws during sampling or its value exceeds the size limit, the row omits that value and lists its name in `errors`.

`openJar()` scripts and `jar(context)` tests save `<name>.timeline.jsonl` in the call directory under `out/`, even when the last page action throws. An Android driver retry writes `<name>-retry.timeline.jsonl`. A lost connection can leave an incomplete recording. The file can include typed text, markup and `getState()` data. Check what your CI workflow uploads before enabling it.
