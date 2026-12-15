---
'thumbjar': minor
---

feat: export the `Jar`, `Thumb` and `Keys` chain types

A test helper that takes or returns a chain can name its type. `jar(context)` returns a `Jar`, `.thumb` a `Thumb`, and `.keys(letters)` a `Keys`, the finger side where `.pick` and `.space` commit the word:

```ts
import type {Jar, Keys, Thumb} from 'thumbjar'
import {jar} from 'thumbjar/vitest'
import type {TestContext} from 'vitest'

function opened(context: TestContext, text: string): Jar {
  return jar(context).page('load', text)
}

function committed(word: Keys, candidate: string): Thumb {
  return word.pick(candidate)
}
```
