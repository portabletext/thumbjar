---
'thumbjar': patch
---

fix: reload Gboard's Japanese dictionary even when your page focuses the editor on startup

On a reused Android emulator with Japanese already set up, `thumbjar run --keyboard ja-JP` now gets through the Gboard dictionary reload when your page focuses its editor on load. Before, it could stop with `Gboard window did not appear` before any test ran.

Dictionary reload screenshots in `out/` show a textarea on a thumbjar page instead of your editor. thumbjar still checks on your page that typing `kyou` offers conversion candidates. iOS is unchanged.
