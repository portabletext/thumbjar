# Writing cases

A case is one `jar(context)` chain. It opens your page, runs its steps on the keyboard and returns what the page recorded.

```ts
import {jar} from 'thumbjar'
import {expect, test} from 'vitest'

test('compose and clear', async (context) => {
  const run = await jar(context).thumb.keys('kyou').enter().page('clear').run()

  expect(run.steps.map((step) => step.status)).toEqual(['done', 'done', 'done'])
  expect(run.text).toEqual('')
})
```

## jar(context)

`jar(context)` takes the Vitest context of the test that calls it and starts a chain for the device project the test file runs in. The project gives the keyboard and the page. The run counts against that test's timeout, skips that test when it cannot drive a step, and names its artifacts after that test. For parameterized tests use `test.for`, which passes the context. `test.each` does not.

The chain has a page side and a finger side.

- `.page(name, args?)` calls a page action.
- `.thumb` switches to the finger side, which taps the keyboard.
- `.steps(list)` appends steps given as plain data, see [steps as data](#steps-as-data).
- `.run()` drives the steps once and returns a `Promise<Run>`.

On the finger side:

- `.keys(letters)` taps one key per character. `letters` names keys by their lowercase letter `a` to `z`, on either layout. Gboard decides whether a key types a capital. On Japanese, pass romaji such as `kyou`.
- `.pick(candidate)` directly after `.keys` taps that conversion candidate. The step fails if the keyboard does not offer it.
- `.space()` directly after `.keys` taps Space. On Japanese iOS it taps Return after it when Space left the word composing, since that is what commits it there.
- Without `.pick` or `.space`, the word stays open for the next step (Android only).
- `.type(text)` taps the keys for `text`, case included, and adds no commit. For example, `.type('=€')` on English Gboard or `.type('€℃')` on Japanese Gboard. If a character is unavailable, the error names it. On Japanese Gboard, some full-width punctuation such as `！` and `「` has no key, so no step can type it.
- `.enter()` taps the action key.
- `.backspace(times = 1)` taps Delete.
- `.page(name, args?)` calls a page action and switches back to the page side.

Every method returns the same chain, so a shared start cannot be reused for two cases: start each case with its own `jar(context)`. A chain the test never runs fails the test, and a chain runs once.

Runs drive the device one at a time, in the order they were started. Time spent waiting for earlier runs counts against the calling test's timeout.

On the first `thumbjar run` for an emulator and Gboard version, thumbjar maps the text layouts. When `.type` needs an unmapped character, thumbjar searches Gboard’s rich-symbol tabs before typing. The search takes up to 90 seconds within the attempt and saves the keys found so far. If time runs out, the error names the missing character and the pages searched. Run thumbjar again to continue the search. If a key produces unexpected input, the step fails with “key map out of date.” Run thumbjar again to rebuild the map.

## Steps as data

`.steps(list)` takes `Step` values, for tests generated from another format. Each one is what a chain method adds.

- `{type: 'compose', letters, commit}` is `.keys(letters)`, with `commit` `{candidate: '今日'}` for `.pick`, `'space'` for `.space()` or `'none'` for neither.
- `{type: 'type', text}` is `.type(text)`.
- `{type: 'enter'}` is `.enter()`.
- `{type: 'backspace', times?}` is `.backspace(times)`.
- `{type: 'page', name, args?}` is `.page(name, args)`.

```ts
import {jar, type Step} from 'thumbjar'

const steps: Step[] = [
  {type: 'page', name: 'load', args: 'x'},
  {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
]

test('from data', async (context) => {
  const run = await jar(context).steps(steps).thumb.enter().run()
  expect(run.text).toEqual('x今日\n')
})
```

## Unsupported steps

Before touching the device, `.run()` checks that it can drive every step. If it cannot, it skips the test with a note naming each step and why, before any step runs. A step that fails while running ends the attempt, see [failed steps](#failed-steps).

## Page steps

A page step awaits the handler registered under `name` in `connectJar({actions})`. `args` must be JSON. A step without `args` passes `null`. The driver evaluates the action in Chrome over the DevTools protocol on Android, and in Safari over WebDriver on iOS, and waits up to 10 seconds for its promise. Resolve it once the editor has rendered: the driver reads the page, and the keyboard (Gboard on Android, the iOS keyboard on iOS) sees the DOM, as soon as it resolves.

An unknown action fails with `Unknown page action: <name>`, and a handler that throws fails with its error. Either is a page exception. It is never retried, and the setup file fails the test file. An action may put any text in the field, so cases with page steps skip the mistap check for digits that no step typed, see [retries](#retries).

## Starting from existing content

Type the starting text with the keyboard, create it in the page when it loads, or load it with a page step (see [page.md](page.md#starting-text)). A page with a `load` action:

```ts
connectJar({
  field,
  getText: () => field.textContent,
  actions: {
    load: async (text) => {
      field.textContent = String(text)
      // Put the caret after the text, where the keyboard types next.
      getSelection().selectAllChildren(field)
      getSelection().collapseToEnd()
      await rendered()
    },
  },
})
```

```ts
const run = await jar(context)
  .page('load', 'Hi')
  .thumb.keys('kyou')
  .space()
  .run()
```

The driver taps the field before the first step, so the action runs after the field has focus, and the selection it sets is the one Gboard types at.

Loaded text starts cold for Gboard: it has no word in progress, no suggestions and nothing learned, unlike text it typed. The check for unexpected digits allows any digit the field held before the first step.

## Run

`.run()` returns a `Run`.

- `text` is the page's text after the last step.
- `selection` is the selection after the last step, or `null` outside the field.
- `state` is the `getState` value after the last step, when the page passes `getState`.
- `events` holds every event from the first step on.
- `steps` holds one record per step.

## Step records

Each record in `run.steps` has these fields.

- `type` is the step's type.
- `status` is `'done'`, `'failed'` or `'skipped'`.
- `reason` says why a step is not `'done'`.
- `textAfter`, `selectionAfter` and `focusedAfter` describe the field after the step.
- `stateAfter` is the `getState` value after the step.
- `events` holds the events the page recorded during the step.
- `keys` lists the keys the driver tapped, in order.

## Boundaries

The driver reads the page at boundaries. Each boundary reads the text, state, selection, focus and event count. The first boundary comes after the field is focused. Each later boundary comes after a step.

A step's `events` are the events between the boundary before it and the boundary after it. Events from loading the page or focusing the field are in no step.

Driver selections in `Run` and its step records count grapheme clusters. Event selections from `connectJar` count UTF-16 offsets.

## Failed steps

A step that throws ends the attempt. Later steps are `'skipped'`. The driver reads the page once more for the failed step's text, selection and focus. Values it cannot read stay `null`.

When a step of the final attempt threw, `.run()` rejects with an error that lists each step's position, type, status, reason and `textAfter`. Its `cause` is the value the step threw.

## Retries

Assertions never retry. The driver retries in these cases.

- A device fault before any keyboard input is retried once. The driver first stops Chrome and checks it restarted with a new process.
- While tapping `.keys`, an unexpected digit from a long press is retried once. A second mistap ends the run as inconclusive.

Any other fault after input is not retried, since that input may still arrive. Each attempt has a 180-second deadline. An adb error that means the device is gone ends the run as device offline. A missing letter is not a retry signal, and the driver never retries to get a preferred candidate.

Artifacts of a retry carry a `-retry` suffix. See [running.md](running.md#artifacts).
