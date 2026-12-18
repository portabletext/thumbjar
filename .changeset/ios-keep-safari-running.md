---
'thumbjar': patch
---

fix: keep Safari running between iOS tests

Safari stays running between iOS tests, avoiding the relaunch that could make it fail to connect, and sessions open faster. thumbjar does not clear Safari's site data, so durable data (cookies, `localStorage`, IndexedDB, cache) can now carry over to later tests and to later runs on a reused simulator, and `sessionStorage` may carry over while Safari's tab survives. To start clean, have your page clear the state it relies on. A different port isolates `localStorage`, IndexedDB and cache, but not cookies. Android already keeps its site data. See [what carries over between tests](docs/running.md#what-carries-over-between-tests).
