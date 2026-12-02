---
'thumbjar': minor
---

feat: type any character on Gboard's symbol pages in a compose step's `text`

A `compose` step's `text` now types any character Gboard shows a key for on its symbol pages, not only `-`, space, `#` and `*`. On English that is the symbol page: the digits and `@ # $ _ & - + ( ) / * " ' : ; ! ? , .`. On Japanese QWERTY it is the number pad and the 記号キーボード panel's 一般 tab: the digits, `( .`, space, ASCII punctuation such as `# * @ ! ? ~ | \ [ ] { } < >`, and `“ ” ‘ ’ ・ ¡ ¿ € £ ¢ © ® ™ ℃ ° § † ‡ ‥ … ‰`. The panel is scrolled when its grid cuts a key off, and its tabs are switched when the one shown lacks the key: Gboard reopens the panel on 履歴, the keys typed last. Typing takes Gboard back to the letters even when the step fails, so a failure does not leave the next test on a symbol page.

```ts
steps: [{type: 'compose', text: '# **bold** (x)!', commit: 'none'}]
```

The keys are read off Gboard's live pages as the step types. A key counts when it is labelled with its character, or with a name thumbjar knows for it. The panel's `円記号`, `華氏` and `数記号` are not used, since their names do not say which character they type. A character with no such key fails the step. A capital letter, a letter on Japanese QWERTY or a control character is still skipped as unsupported. On Japanese QWERTY, type kana with `letters` as before.
