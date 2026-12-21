---
'thumbjar': patch
---

fix: reach the iPad auto-capitals page when the iOS key-map walk resets

On the English iPad keyboard, automatic capitals keep `,` and `.` where manual Shift shows `!` and `?`. The walk now taps delete on the empty letters page to return to automatic capitals and map both pages. If the same letters remain after waiting and reading the keyboard again, the walk taps delete a second time, on the English iPad keyboard only. This change invalidates cached iOS key maps, so the next run rebuilds them.
