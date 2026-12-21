import {spawnSync} from 'node:child_process'
import {writeFileSync} from 'node:fs'
import {createServer, type IncomingMessage} from 'node:http'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {remote} from 'webdriverio'
import {composing} from '../composition.ts'
import {phase} from '../device/util.ts'
import {readKeyMap, writeKeyMap, type KeyMap} from '../key-map.ts'
import {simulatorDirectory} from '../run/ios/simctl.ts'
import {PAGE_LOAD_MS, SESSION_START_MS} from './budget.ts'
import {safariCapabilities, simulatorOf} from './capabilities.ts'
import {
  iosKeyboard,
  walkIosKeyboard,
  selectIosLayout,
  type IosKeyboardSession,
  type IosKeys,
} from './key-map.ts'
import {KEYBOARD_TIP_BUTTON, SAFARI_TIP_BUTTON} from './tips.ts'

const DOCUMENT_EVENTS = [
  'pointerdown',
  'pointerup',
  'pointercancel',
  'touchstart',
  'touchend',
  'touchcancel',
  'click',
  'focusin',
  'focusout',
  'selectionchange',
  'visibilitychange',
]
const WINDOW_EVENTS = ['focus', 'blur', 'load']
const VIEWPORT_EVENTS = ['resize', 'scroll']
const PAGE_EVENTS = new Set([
  ...DOCUMENT_EVENTS,
  ...WINDOW_EVENTS,
  ...VIEWPORT_EVENTS,
])

const FIELD = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<textarea id="field" style="width:95vw"></textarea>
<script>
window.__thumbjarComposition = []
const field = document.getElementById('field')
for (const type of ['compositionstart', 'compositionend']) {
  field.addEventListener(type, () => window.__thumbjarComposition.push({type}))
}
const identity = element => ({id: element?.id || '', tag: element?.tagName || ''})
const viewport = window.visualViewport
function report(event) {
  const body = JSON.stringify({
    type: event.type,
    pageTime: performance.timeOrigin + event.timeStamp,
    target: identity(event.target),
    activeElement: identity(document.activeElement),
    hasFocus: document.hasFocus(),
    visibilityState: document.visibilityState,
    viewport: viewport ? {width: viewport.width, height: viewport.height, offsetTop: viewport.offsetTop} : null,
  })
  if (!navigator.sendBeacon?.('/events', body)) {
    fetch('/events', {method: 'POST', body, keepalive: true}).catch(() => {})
  }
}
const options = {capture: true, passive: true}
for (const type of ${JSON.stringify(DOCUMENT_EVENTS)}) {
  document.addEventListener(type, report, options)
}
for (const type of ${JSON.stringify(WINDOW_EVENTS)}) {
  window.addEventListener(type, report, options)
}
for (const type of ${JSON.stringify(VIEWPORT_EVENTS)}) {
  viewport?.addEventListener(type, report, options)
}
</script>`

const EVENTS_FILE = 'ios-key-map-events.json'
const KEYBOARD = '//XCUIElementTypeKeyboard'
const KEYBOARD_WAIT = 15_000

// An expired waitForExist rejects with this default message. WebdriverIO 9.33 and later also set code
// WAIT_UNTIL_TIMEOUT; 9.27 to 9.32 set no code. A wait that failed any other way has another message (or another
// code), so it never counts as a keyboard that did not appear.
function keyboardTimedOut(error: unknown): boolean {
  const code = (error as {code?: unknown} | undefined)?.code
  return (
    error instanceof Error &&
    (code === undefined || code === 'WAIT_UNTIL_TIMEOUT') &&
    error.message ===
      `element ("${KEYBOARD}") still not existing after ${KEYBOARD_WAIT}ms`
  )
}

function keyMapEvents(out: string, note: (message: string) => void) {
  const clockAnchor = Date.now()
  const records: Array<
    {hostTime: number; mark: string} | {hostTime: number; type: string}
  > = []
  let dropped = 0
  let clicked = false
  let count = 0
  const types = new Set<string>()

  function add(record: (typeof records)[number]) {
    if (records.length === 500) {
      dropped++
      if ('type' in record) {
        return
      }
      records.splice(
        records.findLastIndex((entry) => 'type' in entry),
        1,
      )
    }
    records.push(record)
  }

  function mark(name: string) {
    if (name === 'first click start') {
      clicked = true
    }
    add({mark: name, hostTime: Date.now()})
  }

  function receive(request: IncomingMessage) {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      if (body.length <= 4096) {
        body += chunk
      }
    })
    request.once('end', () => {
      if (body.length > 4096) {
        return
      }
      let event
      try {
        event = JSON.parse(body)
      } catch {
        return
      }
      if (!PAGE_EVENTS.has(event?.type) || 'mark' in event) {
        return
      }
      add({...event, hostTime: Date.now()})
      if (clicked && event.type !== 'load') {
        count++
        types.add(event.type)
      }
    })
  }

  function save() {
    const prefix = 'iOS key map: keyboard never appeared;'
    try {
      writeFileSync(
        join(out, EVENTS_FILE),
        JSON.stringify({version: 1, clockAnchor, records, dropped}),
      )
    } catch (error) {
      note(`${prefix} could not write ${EVENTS_FILE}: ${error}`)
      return
    }
    const summary = count
      ? `${count} event${count === 1 ? '' : 's'} (${[...types].join(', ')})`
      : 'no event after the first click'
    note(`${prefix} the page reported ${summary}, see ${EVENTS_FILE}`)
  }
  return {mark, receive, save}
}

const FIELD_VALUE = "return document.getElementById('field').value"

const COMPOSITION_EVENTS = 'return window.__thumbjarComposition'

const CLEAR_FIELD = `const field = document.getElementById('field')
field.select()
document.execCommand('delete')
field.value = ''`

type Browser = Awaited<ReturnType<typeof remote>>

/**
 * The keyboard's native source, taps at screen points and presses held there, each after `native` switched the
 * session to the native context.
 */
export function nativeKeyboard(
  browser: Browser,
  native: () => Promise<void>,
): IosKeys & {
  pageSources(): Promise<[string, string]>
  doubleTapAt(x: number, y: number): Promise<void>
  holdAt(x: number, y: number, seconds: number): Promise<void>
} {
  return {
    async source() {
      await native()
      return (await browser.execute('mobile: source', {
        format: 'xml',
        excludedAttributes: 'visible,accessible,index,traits',
      })) as string
    },
    async tapAt(x, y) {
      await native()
      await browser.execute('mobile: tap', {x, y})
    },
    async pageSources() {
      await native()
      const source = () =>
        browser.execute('mobile: source', {format: 'xml'}) as Promise<string>
      return [await source(), await source()]
    },
    async doubleTapAt(x, y) {
      await native()
      let timing = {hold: 50, gap: 80}
      try {
        timing = JSON.parse((await import('node:fs')).readFileSync('/tmp/thumbjar-dtap-timing.json', 'utf8'))
      } catch {}
      console.log(`IDT-TIMING ${JSON.stringify(timing)}`)
      // Two touch taps as pointer actions: WDA's own double tap often left the word unselected.
      await browser.performActions([
        {
          type: 'pointer',
          id: 'finger',
          parameters: {pointerType: 'touch'},
          actions: [
            {
              type: 'pointerMove',
              duration: 0,
              x: Math.round(x),
              y: Math.round(y),
            },
            {type: 'pointerDown', button: 0},
            {type: 'pause', duration: timing.hold},
            {type: 'pointerUp', button: 0},
            {type: 'pause', duration: timing.gap},
            {type: 'pointerDown', button: 0},
            {type: 'pause', duration: timing.hold},
            {type: 'pointerUp', button: 0},
          ],
        },
      ])
      await browser.releaseActions()
    },
    async holdAt(x, y, seconds) {
      await native()
      await browser.execute('mobile: touchAndHold', {x, y, duration: seconds})
    },
  }
}

/**
 * The map of the simulator's keyboard for `keyboard`, from the cache in `~/.thumbjar` when it holds one for this
 * simulator runtime and device type, else walked in Mobile Safari on a page of its own. Either way it is written to
 * `out/thumbjar-keys.json`, which the tests then read. `env` names the simulator, as `THUMBJAR_IOS_UDID` and
 * `THUMBJAR_IOS_VERSION`; `thumbjar run` passes the environment its own stages share. `note` says where the map
 * came from, as a PHASE line unless the caller logs it itself.
 */
export async function iosKeyMap(
  keyboard: string,
  out: string,
  env: NodeJS.ProcessEnv = process.env,
  note: (message: string) => void = phase,
): Promise<KeyMap> {
  const device = join(simulator(env), 'device.plist')
  const runtime = plist(device, 'runtime', 'raw')
    .trim()
    .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '')
  const read = simulatorDeviceType(device)
  const deviceType = 'identifier' in read ? read.identifier : undefined
  const {tag, layout} = iosKeyboard(keyboard)
  // v2 leaves the space key out. v3 numbers keys after dropping iPad-only controls and duplicate space nodes.
  const cacheFile = deviceType
    ? join(
        iosKeyMapDirectory(),
        `${runtime}.thumbjar-keys-v3-${deviceType}-${tag}-${layout}.json`,
      )
    : undefined
  if (cacheFile) {
    const cached = readKeyMap(cacheFile)
    if (
      cached?.keyboard === tag &&
      cached.layout === layout &&
      cached.runtime === runtime &&
      cached.deviceType === deviceType
    ) {
      note('iOS key map loaded from cache')
      return provided({...cached, cacheFile}, out)
    }
  } else if ('reason' in read) {
    note(`iOS key map cache not used: ${read.reason}`)
  }
  const enabled = enabledKeyboards(env)
  const events = keyMapEvents(out, note)
  // Each answered GET is noted, once the response is out, so a walk that did not find its field says whether
  // Safari ever asked for the page. The page's event reports (POST /events) are not noted.
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/events') {
      events.receive(request)
      request.once('end', () => response.writeHead(204).end())
      return
    }
    response.once('finish', () =>
      note(`iOS key map page served ${request.method} ${request.url}`),
    )
    response.writeHead(200, {'content-type': 'text/html'})
    response.end(FIELD)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('The iOS key map page could not get a port.')
  }
  let browser: Browser | undefined
  try {
    browser = await remote({
      hostname: '127.0.0.1',
      port: 4723,
      logLevel: 'warn',
      connectionRetryTimeout: SESSION_START_MS,
      connectionRetryCount: 0,
      capabilities: safariCapabilities(simulatorOf(env)),
    })
    const contexts = (await browser.getContexts()) as Array<
      string | {id: string}
    >
    const web = contexts
      .map((entry) => (typeof entry === 'string' ? entry : entry.id))
      .find((id) => id.startsWith('WEBVIEW'))
    if (!web) {
      throw new Error('Mobile Safari has no web context to map the keys in.')
    }
    // Each read of the keys and of the field switches context, so a switch to the current one is left out.
    let current = ''
    const to = async (name: string) => {
      if (current !== name) {
        await browser!.switchContext(name)
        current = name
      }
    }
    const page = () => to(web)
    const native = () => to('NATIVE_APP')
    await page()
    const url = `http://127.0.0.1:${address.port}/`
    await browser.url(url)
    events.mark('navigation returned')
    // The navigation returns on the driver's own page-load deadline whether or not the page loaded, so the
    // field is waited for rather than taken to be there. A tap into a page that is not up types nowhere.
    const field = browser.$('#field')
    // The wait throws this message as it runs out, in every WebdriverIO 9; every other failure of the wait,
    // such as a session that went away under it, keeps the reason it came with.
    await field.waitForExist({
      timeout: PAGE_LOAD_MS,
      timeoutMsg: `The iOS key map page never loaded: Mobile Safari had no field ${PAGE_LOAD_MS / 1000}s after the navigation to ${url} returned.`,
    })
    events.mark('field found')
    events.mark('first click start')
    await field.click()
    events.mark('first click end')
    await native()
    const keyboard = browser.$(KEYBOARD)
    try {
      await keyboard.waitForExist({timeout: KEYBOARD_WAIT})
    } catch (first) {
      if (keyboardTimedOut(first)) {
        events.mark('first keyboard wait timed out')
      }
      events.mark('fallback click start')
      await browser
        .$('(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]')
        .click()
      events.mark('fallback click end')
      try {
        await keyboard.waitForExist({timeout: KEYBOARD_WAIT})
      } catch (second) {
        if (keyboardTimedOut(first) && keyboardTimedOut(second)) {
          events.mark('second wait timed out')
          events.save()
        }
        throw second
      }
    }
    for (const selector of [KEYBOARD_TIP_BUTTON, SAFARI_TIP_BUTTON]) {
      const button = browser.$(selector)
      if (await button.isExisting()) {
        await button.click()
      }
    }
    const session: IosKeyboardSession = {
      ...nativeKeyboard(browser, native),
      async fieldValue() {
        await page()
        return (await browser!.execute(FIELD_VALUE)) as string
      },
      async clearField() {
        await page()
        await browser!.execute(CLEAR_FIELD)
      },
      async composing() {
        await page()
        const events = (await browser!.execute(COMPOSITION_EVENTS)) as Array<{
          type: string
        }>
        return composing(events)
      },
    }
    await selectIosLayout(session, layout, enabled)
    const walked = await walkIosKeyboard(session)
    const map: KeyMap = {...walked, keyboard: tag, layout, runtime}
    if (deviceType && cacheFile) {
      map.deviceType = deviceType
      writeKeyMap(cacheFile, map)
      map.cacheFile = cacheFile
    }
    note(`iOS key map walked ${map.pages.length} pages`)
    return provided(map, out)
  } finally {
    server.close()
    await browser?.deleteSession().catch(() => {})
  }
}

/** The simulator's exact device type identifier, or why it can't key the cache (it becomes part of a file name). */
function simulatorDeviceType(
  device: string,
): {identifier: string} | {reason: string} {
  let identifier: string
  try {
    identifier = plist(device, 'deviceType', 'raw').trim()
  } catch (error) {
    return {reason: (error as Error).message}
  }
  return /^com\.apple\.CoreSimulator\.SimDeviceType\.[\w.()-]+$/.test(
    identifier,
  )
    ? {identifier}
    : {
        reason: `deviceType ${JSON.stringify(identifier)} in device.plist is not a simulator device type identifier.`,
      }
}

/** Where the walked maps are cached, by simulator runtime, device type, keyboard and layout. */
export function iosKeyMapDirectory(): string {
  return join(homedir(), '.thumbjar')
}

/** The simulator's data directory, from the `THUMBJAR_IOS_UDID` in `env` that selects the simulator. */
function simulator(env: NodeJS.ProcessEnv): string {
  const udid = env.THUMBJAR_IOS_UDID
  if (!udid) {
    throw new Error(
      'Set THUMBJAR_IOS_UDID to the simulator to type on, see the thumbjar README.',
    )
  }
  return simulatorDirectory(udid)
}

/** The number of keyboards enabled in the simulator, the length of `AppleKeyboards` in its global preferences. */
function enabledKeyboards(env: NodeJS.ProcessEnv): number {
  const preferences = join(
    simulator(env),
    'data',
    'Library',
    'Preferences',
    '.GlobalPreferences.plist',
  )
  const keyboards: unknown = JSON.parse(
    plistJson(plist(preferences, 'AppleKeyboards', 'xml1'), preferences),
  )
  if (!Array.isArray(keyboards)) {
    throw new Error(`AppleKeyboards in ${preferences} is not a list.`)
  }
  return keyboards.length
}

function provided(map: KeyMap, out: string): KeyMap {
  writeKeyMap(join(out, 'thumbjar-keys.json'), map)
  return map
}

/** The value at `key` in the plist `file`, read with `plutil` on the host. */
function plist(file: string, key: string, format: 'raw' | 'xml1'): string {
  const read = spawnSync('plutil', ['-extract', key, format, '-o', '-', file], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (read.status !== 0) {
    const reason = (read.stderr || read.error?.message || '').trim()
    throw new Error(
      `Could not read ${key} from ${file}${reason ? `: ${reason}` : ''}.`,
    )
  }
  return read.stdout
}

/**
 * `xml`, one value extracted from `file`, as JSON. `plutil -extract <key> json` refuses the whole file once it holds
 * any `<data>` value, which iOS writes into the global preferences after boot, so the value is extracted as XML and
 * converted on its own.
 */
function plistJson(xml: string, file: string): string {
  const converted = spawnSync('plutil', ['-convert', 'json', '-o', '-', '-'], {
    input: xml,
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (converted.status !== 0) {
    const reason = (converted.stderr || converted.error?.message || '').trim()
    throw new Error(
      `Could not read AppleKeyboards from ${file} as JSON${reason ? `: ${reason}` : ''}.`,
    )
  }
  return converted.stdout
}
