---
'thumbjar': minor
---

feat: add `openJar`, which types on the device `thumbjar run` prepared without a test runner

`openJar()` from `thumbjar` returns the same chain as `jar(context)`, so a device case can be written for any test runner or none. Run the command under `thumbjar run`, which prepares the device the chain types on.

```ts
import {openJar} from 'thumbjar'

const run = await openJar()
  .page('load', 'x')
  .thumb.keys('kyou')
  .pick('今日')
  .run()
```

Two options say what only the runner around it knows: `signal` aborts the device work in flight when a test times out, and `name` names the call's artifact folder. A step the keyboard cannot drive rejects with the exported `UnsupportedStepsError`, and its `note` names each step and why. The check runs before any device work, except for an Android `.type` character with no key, which is found only during the run, so earlier steps may already have run.

The workers of one command take turns on the device, so a command that runs several of them never has two typing at once. After your command exits, `thumbjar run` writes `verdict.json` and the GitHub summary from what the calls and Vitest tests recorded in `out/`.
