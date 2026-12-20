---
'thumbjar': minor
---

feat: run iOS tests on a tablet simulator with form

Use `thumbjar setup ios --tablet` to add an iPad Pro 11-inch simulator alongside the iPhone. Set `form: 'tablet'` in `jarProject` and pass `--form tablet` to `thumbjar run --device ios`. Use `en-US` in portrait. Other iPads are refused, including through `THUMBJAR_IOS_UDID`. On iOS, `jarTarget()` returns the project's `form`, which defaults to `'phone'`. A simulator in landscape is now refused instead of typing, on iPhone and iPad.
