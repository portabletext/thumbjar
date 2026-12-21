---
'thumbjar': patch
---

fix: keep the emoji keyboard enabled across iOS simulator reboots

iOS runs now enable the emoji keyboard after the text keyboards, so the keyboard's bottom row is the same on every boot and the cached key map keeps matching. A booted simulator without emoji is reseeded once, and preparation fails if iOS drops emoji after boot. The next iOS run rebuilds its cached key map once.
