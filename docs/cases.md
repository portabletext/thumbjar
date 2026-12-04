# Writing cases

A case is one `runOnDevice` call. It opens your page, runs a list of steps on the keyboard and returns what the page recorded.

```ts
import {runOnDevice} from 'thumbjar'
import {expect, test} from 'vitest'

test('compose and clear', async (context) => {
  const run = await runOnDevice(context, {
    steps: [
      {type: 'compose', letters: 'kyou', commit: 'none'},
      {type: 'enter'},
      {type: 'page', action: 'clear'},
    ],
  })

  expect(run.steps.map((step) => step.status)).toEqual(['done', 'done', 'done'])
  expect(run.text).toEqual('')
})
```

## runOnDevice

`runOnDevice(context, options)` takes the Vitest context of the test that calls it. That test owns the call's timeout, skip and artifact names. For parameterized tests use `test.for`, which passes the context. `test.each` does not.

The keyboard and page URL come from the device project's provided context. The options are these.

- `steps` is the list of steps.
- `page` is an optional page override, resolved relative to the project page URL. Escaping the served directory throws.

Calls drive the device one at a time, in the order they were made. Time spent waiting for earlier calls counts against the calling test's timeout.

## Steps

- `{type: 'compose', letters, commit?}` taps letter keys. `letters` names keys by their lowercase letter `a` to `z`, on either layout. Gboard decides whether a key types a capital. On Japanese, pass romaji such as `kyou`.
- `{type: 'compose', text, commit?}` types text. On English it types `a` to `z` and `A` to `Z` on the letters in the case given, tapping Shift when Gboard's letters show the other case, as at the start of a field, where Gboard capitalises by itself, and any other character on Gboard's symbol page, which has the digits, space and `@ # $ _ & - + ( ) / * " ' : ; ! ? , .`. On Japanese it types no letter, and any other character on the number pad or the 記号キーボード panel's 一般 tab, which have the digits, space and ``( . ! @ # $ % ^ & * ) ' " = _ ` : ; ? ~ | - \ / [ ] { } < > “ ” ‘ ’ ・ ¡ ¿ € £ ¢ © ® ™ ℃ ° § † ‡ ‥ … ‰``, scrolling the panel to a key it cuts off. The panel opens on its 履歴 tab once a key on it has typed, so a character the shown tab lacks is looked for on the tab that had it, then on the panel's other tabs. A step that fails still takes Gboard back to the letters, so the next step or test starts there. A key labelled with its character, or with a name thumbjar knows, types it: the panel's `円記号`, `華氏` and `数記号` are not used, since their names do not say which character they type. A case with a letter beyond `a` to `z` in either case, a letter on Japanese or a control character is unsupported, and a character no page has a key for fails the step.
- `{type: 'enter'}` taps the action key.
- `{type: 'backspace', times?}` taps Delete, once by default.
- `{type: 'page', action, args?}` awaits a page action.

A compose step's `commit` says how it ends.

- `'space'` taps Space. This is the default.
- `'none'` leaves the composition open for the next step.
- `{candidate: '今日'}` taps that conversion candidate. The step fails if Gboard does not offer it.

Before touching the device, `runOnDevice` checks that it can drive every step. If it cannot, it skips the test with a note naming each step and why. A case never runs halfway.

## Page steps

A page step awaits the handler registered under `action` in `recordInput({actions})`. The page names its actions, and thumbjar defines none. `args` must be JSON. A step without `args` passes `null`. The driver evaluates the action in Chrome over the DevTools protocol on Android, and in Safari over WebDriver on iOS, and waits up to 10 seconds for its promise. Resolve it once the editor has rendered: the driver reads the page, and the keyboard (Gboard on Android, the iOS keyboard on iOS) sees the DOM, as soon as it resolves.

An unknown action fails with `Unknown page action: <name>`, and a handler that throws fails with its error. Either is a page exception. It is never retried, and the setup file fails the test file. Cases with page steps skip the check for unexpected digits in the final text, since an action may put any text in the field.

## Starting from existing content

`runOnDevice` has no starting-text option. Type the text with a `compose` step, create it in the page when it loads, or load it with a page step (see [page.md](page.md#starting-text)). A page with a `load` action:

```ts
recordInput({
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
steps: [
  {type: 'page', action: 'load', args: 'Hi'},
  {type: 'compose', letters: 'kyou', commit: 'space'},
]
```

The driver taps the field before the first step, so the action runs after the field has focus, and the selection it sets is the one Gboard types at. The load is `run.steps[0]`, and the typing starts at `run.steps[1]`.

Loaded text starts cold for Gboard: it has no word in progress, no suggestions and nothing learned, unlike text it typed. The check for unexpected digits allows any digit the field held before the first step.

## Run

`runOnDevice` returns a `Run`.

- `text` is the page's text after the last step.
- `selection` is the selection after the last step, or `null` outside the field.
- `state` is the `getState` value after the last step, when the page passes `getState`.
- `events` holds every event from the first step on.
- `steps` holds one `StepRecord` per step.

## StepRecord

- `type` is the step's type.
- `status` is `'done'`, `'failed'` or `'skipped'`.
- `reason` says why a step is not `'done'`.
- `textAfter`, `selectionAfter` and `focusedAfter` describe the field after the step.
- `stateAfter` is the `getState` value after the step.
- `events` holds the events the page recorded during the step.
- `keys` lists the keys the driver tapped, in order.

## Boundaries

The driver reads the page at boundaries. Each boundary reads the text, state, selection, focus and event count in one page evaluation. The first boundary comes after the field is focused. Each later boundary comes after a step.

A step's `events` are the events between the boundary before it and the boundary after it. Events from loading the page or focusing the field are in no step.

Driver selections in `Run` and `StepRecord` count grapheme clusters. Event selections from `recordInput` count UTF-16 offsets.

## Failed steps

A step that throws ends the attempt. Later steps are `'skipped'`. The driver reads the page once more for the failed step's text, selection and focus. Values it cannot read stay `null`.

When a step of the final attempt threw, `runOnDevice` rejects with an error that lists each step's position, type, status, reason and `textAfter`. Its `cause` is the value the step threw.

## Retries

Assertions never retry. Only driver faults do, and only in these cases.

- A fault before any keyboard input is retried once. The driver first stops Chrome and checks it restarted with a new process.
- A classified mistap is retried once. That is an unexpected digit from a letter key's long press, or a recorded symbol popup. A second mistap ends the call as inconclusive.

Any other fault after input is not retried, since that input may still arrive. Each attempt has a 180-second deadline. An adb error that means the device is gone ends the call as device offline. A missing letter is not a retry signal, and the driver never retries to get a preferred candidate.

Artifacts of a retry carry a `-retry` suffix. See [running.md](running.md#artifacts).
