---
'thumbjar': patch
---

fix: reach the iPad auto-capitals page when the iOS key-map walk resets

On the English iPad keyboard, automatic capitals keep `,` and `.` where manual Shift shows `!` and `?`. The walk now taps delete once on the empty letters page to return to automatic capitals and map both pages. If the letters stay after the tap, the walk reads the keyboard again before accepting them, so a late switch is not mapped as letters. This change invalidates cached iOS key maps, so the next run rebuilds them.
