---
'thumbjar': patch
---

fix: get past iOS's one-time tips on a fresh simulator

thumbjar closes iOS's and Safari's one-time tips before it types, so a run on a simulator nobody has used yet types into the field rather than into a tip. A step whose keys reached the page as nothing now fails naming those keys: `the keys k y o u typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard`.
