---
'thumbjar': minor
---

feat: type capitals in a compose step's text with Gboard's Shift key

A `compose` step's `text` on English now types exactly the case it is given: before each letter the driver reads Gboard's Shift state off its letter keys, which show capitals while Shift is on, and taps Shift when the letter wants the other case. `text: 'Hello World'` types `Hello World`, and `text: 'hello'` types `hello` at the start of a field, where Gboard capitalises the first letter by itself, by turning that Shift off first.

```ts
steps: [{type: 'compose', text: 'Hello World', commit: 'none'}]
```

A space between two letters, as in `Hello World`, is typed on Gboard's symbol page, which Gboard leaves by itself after Space only when another key typed there first. The driver now reads where Gboard went after such a Space instead of assuming the letters, which before failed the step with `Gboard did not show layout 'letters'`.

`letters` is unchanged: it names keys by their lowercase letter and leaves the case to Gboard. Japanese is unchanged.
