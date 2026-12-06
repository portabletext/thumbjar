---
'thumbjar': patch
---

fix: wait up to 30 seconds for Safari's page when an iOS test starts

An iOS test could fail before its first step with "did not return any connected web applications" when Safari took longer than 5 seconds to show the page after launching. thumbjar now waits up to 30 seconds, so these sessions start instead of failing.
