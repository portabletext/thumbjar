---
'thumbjar': major
---

feat!: accept regional BCP-47 tags and optional layouts for Gboard keyboards

Pass a tag with a region to `keyboard`, such as `ru-RU`, and optionally set `layout` to the name shown in Gboard for languages other than Japanese. Change `'ja'` to `'ja-JP'` and `'en'` to `'en-US'` in Android and iOS projects.

Android preparation leaves the emulator on your project’s Gboard language and layout. Each run checks that selection before it types. If you omit `layout`, preparation uses Gboard’s default for that language. For `ja-JP`, it selects romaji QWERTY and keeps the default `en-US` layout for the dictionary check.
