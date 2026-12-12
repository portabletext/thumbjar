---
'thumbjar': major
---

feat!: jarProject requires the device option

Every `jarProject` says which platform it types on: `device: 'android'` for Gboard on Android, `device: 'ios'` for the iOS Simulator's keyboard. Add `device: 'android'` to each project that leaves it out.

```ts
// Before
jarProject({
  keyboard: 'ja-JP',
  page: 'dist/index.html',
  include: ['tests/ja.test.ts'],
})

// After
jarProject({
  device: 'android',
  keyboard: 'ja-JP',
  page: 'dist/index.html',
  include: ['tests/ja.test.ts'],
})
```
