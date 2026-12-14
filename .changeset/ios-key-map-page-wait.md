---
'thumbjar': patch
---

fix: wait for the iOS key map page before tapping into it

The iOS key map walk now waits up to a minute for its page before it taps into the page's field. A walk whose page never comes up fails saying the key map page never loaded, rather than naming a field it could not click, and `phases.log` holds a line for each request the page's server answered.
