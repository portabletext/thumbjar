---
'thumbjar': patch
---

fix: fail the file when a declared call completed and its test then skipped

A `test.fails` test that declares `expectPageException`, whose call completes without a page exception and which then calls `context.skip()`, now fails the file, as the docs describe. Before, the file passed when no other test in it failed.
