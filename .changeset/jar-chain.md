---
'thumbjar': major
---

feat!: replace runOnDevice with the jar(context) chain

A device test now starts a chain with `jar(context)` and ends it with `.run()`. `runOnDevice` is removed.

```ts
// Before
import {runOnDevice} from 'thumbjar'

const run = await runOnDevice(context, {
  steps: [
    {type: 'page', action: 'load', args: 'x'},
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    {type: 'enter'},
  ],
})

// After
import {jar} from 'thumbjar'

const run = await jar(context)
  .page('load', 'x')
  .thumb.keys('kyou')
  .pick('今日')
  .enter()
  .run()
```

A chain has a page side and a finger side. `.thumb` switches to the finger side, where the keyboard steps are. Each step has a chain method:

| Before                                                             | After                                  |
| ------------------------------------------------------------------ | -------------------------------------- |
| `{type: 'compose', letters, commit: {candidate}}`                  | `.thumb.keys(letters).pick(candidate)` |
| `{type: 'compose', letters, commit: 'space'}`, or `commit` omitted | `.thumb.keys(letters).space()`         |
| `{type: 'compose', letters, commit: 'none'}`                       | `.thumb.keys(letters)`, Android only   |
| `{type: 'compose', text, commit: 'none'}`                          | `.thumb.type(text)`                    |
| `{type: 'enter'}`                                                  | `.thumb.enter()`                       |
| `{type: 'backspace', times}`                                       | `.thumb.backspace(times)`              |
| `{type: 'page', action, args}`                                     | `.page(action, args)`                  |

`.pick` and `.space()` go directly after `.keys`. `.page(…)` on the finger side goes back to the page side, so steps chain in any order: `jar(context).thumb.keys('kyo').page('remoteBold').thumb.keys('u').pick('今日').run()`.

To keep steps as data, for example in generated tests, pass them to `.steps(list)`: `jar(context).steps(steps).run()`. The `Step` type changed:

- A `compose` step needs `commit`. Write `commit: 'space'` where you left it out.
- A `compose` step with `text` and `commit: 'none'` becomes `{type: 'type', text}`, which never commits. A `compose` step with `text` that left `commit` out or set `'space'` also tapped Space; keep that Space by ending the text with one: `{type: 'type', text: 'hello '}`, or `.thumb.type('hello ')`.
- A `page` step names its action in `name`: `{type: 'page', name: 'load', args: 'x'}`.

Await every chain's `.run()`. A test that starts a chain and never runs it fails, with an error that says the chain never ran, and so does a test that ends before its `.run()` finished, with an error that says to await it. A chain runs once.

The `page` option is removed. Give the project's page an action that sets up the state the test needs, and call it with `.page(name, args)`.

`thumbjar` exports `jar` and the types `Step`, `Run` and `Json`. `ComposeStep`, `Commit`, `EnterStep`, `BackspaceStep`, `PageStep`, `RunOnDeviceOptions`, `StepRecord`, `StepStatus`, `PageEvent`, `GraphemeSelection` and `Verdict` are no longer exported. `Run` is what `.run()` returns: reach a step record as `Run['steps'][number]` and an event as `Run['events'][number]`. `verdict.json` is documented in docs/running.md.

`THUMBJAR_OUT_DIR` is no longer read. Artifacts go to `out/` under the directory you start `thumbjar run` in.
