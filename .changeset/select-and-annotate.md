---
'thumbjar': minor
---

feat: double-tap the text and tap page controls with .doubleTap(at) and .tapPage(selector)

Double tap a grapheme and assert the recorded `selectionAfter`, then tap a page control. Both platforms selected an English word; Japanese ranges differed (iOS `今日`, Android `は`), as did selections around emoji. The double tap has the same refusals as `.tap(at)` and does not promise a menu. A double tap that leaves no text selected fails its step, without a repeat: the iOS simulator sometimes takes one as two taps that only place the caret.

A page tap requires one stable, fully visible top-document match. Invalid selectors, iframe targets, detached or empty elements and page, menu or keyboard coverage refuse without touching. The iOS menu can cover controls below the selection; Android's toolbar can appear after both checks. A trusted pointerdown confirms arrival, not a click. Missing arrival fails without a resend.
