---
'thumbjar': major
---

feat!: replace `runOnDevice` with the `jar(context)` chain

A device test starts a chain with `jar(context)` from `thumbjar/vitest` and ends it with `.run()`. `runOnDevice` is removed, with its `url`, `keyboard` and `prefix` options: the keyboard comes from `thumbjar run --keyboard`, which the project checks, and the page from `thumbjar run --page`.

```ts
// Before
import {runOnDevice} from 'thumbjar'

const run = await runOnDevice(context, {
  url: 'http://localhost:8765/editor.html',
  keyboard: 'ja',
  prefix: 'x',
  steps: [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    {type: 'enter'},
  ],
})

// After
import {jar} from 'thumbjar/vitest'

const run = await jar(context)
  .page('load', 'x')
  .thumb.keys('kyou')
  .pick('今日')
  .enter()
  .run()
```

A chain has a page side and a finger side. `.thumb` switches to the finger side, and `.page(name, args)` switches back, so steps chain in any order. The finger side has `.keys(letters).pick(candidate)` and `.keys(letters).space()` for a composed word, `.keys(letters)` alone to leave it open (Android only), `.type(text)` for text that never commits, `.enter()` and `.backspace(times)`.

The driver no longer adds a `prefix` search parameter to the page URL. The page owns the field's starting text: type it, create it when the page loads, or set it with an action the page defines and the chain calls with `.page(name, args)`, as `load` does above. Remove `prefix: ''` from calls with no starting text. The load is `run.steps[0]`, so assertions on the steps after it shift by one. The result JSON no longer has a `prefix` field.

A step that is not a step now fails the test, before anything reaches the device, naming each by its position and type. A skipped test passes the run and tells you nothing about your editor, so fix the step it names. That covers `null` in a list of steps, `.backspace(0)`, `.page('')` and `.keys('Hello')`: `.keys` takes lowercase `a` to `z`, so write `.type('Hello')` for text with its case.

Await every chain's `.run()`. A test that never runs its chain, or ends before `.run()` finishes, fails saying so.

To keep steps as data, pass them to `.steps(list)`. `Step` changed: a `compose` step needs `commit`, so write `commit: 'space'` where you left it out; a `compose` step with `text` becomes `{type: 'type', text}`, which does not tap Space, so end the text with a space where you relied on it; a `page` step names its action in `name`, not `action`.

`thumbjar` exports the types `Step`, `Run` and `Json`. The other step and result types, and `Verdict`, are removed: reach a step record as `Run['steps'][number]`. `verdict.json` is documented in docs/running.md.
