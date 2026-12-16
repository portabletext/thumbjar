---
'thumbjar': minor
---

feat: test a page a dev server serves with `thumbjar run --url`

`thumbjar run --url http://localhost:5173/ --server 'vite --host 127.0.0.1 --port 5173 --strictPort'` starts Vite, waits until the page answers, and stops Vite when the run ends, so the page needs no build step. Without `--server`, `--url` tests a page that is already being served.

The run fails before it prepares the device when the page does not answer, and with `--server` also when something else already answers at the URL or the server exits first.
