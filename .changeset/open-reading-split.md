---
'thumbjar': minor
---

feat: let a test expect a page step to split the composition

Use `expectFailure(context, {kind: 'composition-split'})` in `test.fails` when the next letters start a second recorded composition after a page step during an open Android Gboard `ja-JP` reading, without a recorded end for that reading. The call fails without a retry. `expectFailure` also covers `conversion-row-gone` and `page-exception`; `expectConversionRowGone` and `expectPageException` keep working. A skipped test that caught an undeclared page exception is now reported as failed, as the setup gate already fails its file.
