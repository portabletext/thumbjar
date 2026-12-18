import {spawnSync} from 'node:child_process'
import {createServer} from 'node:http'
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

const FIELD = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<textarea id="field" style="width:95vw"></textarea>
<script>
window.__thumbjarComposition = []
const field = document.getElementById('field')
for (const type of ['compositionstart', 'compositionend']) {
  field.addEventListener(type, () => window.__thumbjarComposition.push({type}))
}
</script>`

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
): IosKeys & {holdAt(x: number, y: number, seconds: number): Promise<void>} {
  return {
    async source() {
      await native()
      return (await browser.execute('mobile: source', {
        format: 'xml',
        excludedAttributes: 'visible,accessible,index,traits,enabled',
      })) as string
    },
    async tapAt(x, y) {
      await native()
      await browser.execute('mobile: tap', {x, y})
    },
    async holdAt(x, y, seconds) {
      await native()
      await browser.execute('mobile: touchAndHold', {x, y, duration: seconds})
    },
  }
}

/**
 * The map of the simulator's keyboard for `keyboard`, from the cache in `~/.thumbjar` when it holds one for this
 * simulator runtime, else walked in Mobile Safari on a page of its own and cached. Either way it is written to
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
  const runtime = plist(join(simulator(env), 'device.plist'), 'runtime', 'raw')
    .trim()
    .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '')
  const {tag, layout} = iosKeyboard(keyboard)
  // v2 leaves the space key out of each page. A v1 map holds it, so its pages never match the keyboard on screen.
  const cacheFile = join(
    iosKeyMapDirectory(),
    `${runtime}.thumbjar-keys-v2-${tag}-${layout}.json`,
  )
  const cached = readKeyMap(cacheFile)
  if (cached?.keyboard === tag && cached.layout === layout) {
    note('iOS key map loaded from cache')
    return provided({...cached, cacheFile}, out)
  }
  const enabled = enabledKeyboards(env)
  // Each answered request is noted, once the response is out, so a walk that did not find its field says
  // whether Safari ever asked for the page.
  const server = createServer((request, response) => {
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
    // The navigation returns on the driver's own page-load deadline whether or not the page loaded, so the
    // field is waited for rather than taken to be there. A tap into a page that is not up types nowhere.
    const field = browser.$('#field')
    // The wait throws this message as it runs out, in every WebdriverIO 9; every other failure of the wait,
    // such as a session that went away under it, keeps the reason it came with.
    await field.waitForExist({
      timeout: PAGE_LOAD_MS,
      timeoutMsg: `The iOS key map page never loaded: Mobile Safari had no field ${PAGE_LOAD_MS / 1000}s after the navigation to ${url} returned.`,
    })
    await field.click()
    await native()
    const keyboard = browser.$('//XCUIElementTypeKeyboard')
    try {
      await keyboard.waitForExist({timeout: 15_000})
    } catch {
      await browser
        .$('(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]')
        .click()
      await keyboard.waitForExist({timeout: 15_000})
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
    const map = {...walked, keyboard: tag, layout}
    writeKeyMap(cacheFile, map)
    note(`iOS key map walked ${map.pages.length} pages`)
    return provided({...map, cacheFile}, out)
  } finally {
    server.close()
    await browser?.deleteSession().catch(() => {})
  }
}

/** Where the walked maps are cached, by simulator runtime, keyboard and layout. */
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
