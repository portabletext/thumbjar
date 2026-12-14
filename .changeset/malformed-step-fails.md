---
'thumbjar': major
---

feat!: a malformed step fails the test instead of skipping it

A step that is not a step now fails the test, on Android and iOS alike, before anything reaches the device. The error names every malformed step by its position and type:

```
Malformed step 2 (backspace): `times` is 0, not a positive integer
```

A step is malformed when it is not an object, when its `type` is not one of the five, or when a field it needs is missing or has the wrong value: `null` in a list of steps, `{type: 'compose', text}` or `{type: 'page', action}` in the shapes thumbjar 1.x had, `.backspace(0)`, `.backspace(1.5)`, `.page('')`. Before, each of these skipped the test, which passed the run with exit code 0 and told you nothing about your editor. Fix the step the error names and run again.

`.keys(letters)` names keys by their lowercase letter `a` to `z`, so `.keys('Hello')` is malformed too, on both platforms, with one message that points at the method you want:

```
Malformed step 1 (compose): `letters` names keys by their lowercase letter a to z, and 'H' is not one, so pass that text to `.type(text)`
```

Write `.type('Hello')` to type text with its case, and keep `.keys` for the key sequence a keyboard converts, such as `.keys('kyou').pick('今日')`.

A step the platform's keyboard cannot drive still skips the test with a note: `.pick` on a non-Japanese keyboard, `.type` with control characters or with letters on Japanese, and on iOS an uncommitted `.keys` or an empty `ja-JP` `.keys`.
