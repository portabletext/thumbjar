---
'thumbjar': patch
---

fix: keep thumbjar's internal Vitest context out of your types

`inject('thumbjar')`, `inject('thumbjarOutDir')` and `inject('thumbjarKeys')` no longer autocomplete or type-check in your tests, and thumbjar's key map types no longer reach your project. Read the keyboard, page and out directory from your own `jarProject` call or Vitest `provide` instead.
