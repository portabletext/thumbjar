// SCRATCH iPad probe: serves a page that reports Safari's identity back, and logs the request headers.
import {createServer} from 'node:http'
const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body>id<script>
fetch('/id?' + encodeURIComponent(JSON.stringify({ua: navigator.userAgent, platform: navigator.platform,
 maxTouchPoints: navigator.maxTouchPoints, screen: [screen.width, screen.height], inner: [innerWidth, innerHeight],
 dpr: devicePixelRatio, pointerCoarse: matchMedia('(pointer: coarse)').matches, hoverNone: matchMedia('(hover: none)').matches,
 ontouchstart: 'ontouchstart' in window, uaData: navigator.userAgentData ?? null})))</script>`
createServer((req, res) => {
  console.log(JSON.stringify({url: decodeURIComponent(req.url), ua: req.headers['user-agent']}))
  res.setHeader('content-type', 'text/html')
  res.end(req.url.startsWith('/id') ? 'ok' : page)
}).listen(8799, '127.0.0.1')
