---
'thumbjar': patch
---

fix: take Safari's one-time tip away before an iOS run's first tap

On a simulator nobody has used yet, Safari's one-time tip is a popover over the page when the session's first tap on the field lands, and a tap the popover takes never reaches the field. `thumbjar run` now starts Safari with its tips off, so the tip can no longer take that tap. Each run says which tap did it in `out/vitest.log`, as `first tap: Safari tip not on screen, focused by the first tap`, and names the fallback tap on the web view's text view when that is what focused it.
