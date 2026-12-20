---
'thumbjar': patch
---

fix: tap the caret on an empty line whose br sits in inline wrappers

When the caret has no rectangle, `.tapCaret()` can now tap the content start of an empty block containing a single chain of plain inline wrappers around one `<br>`. The selection check still compares text offsets, not DOM points.
