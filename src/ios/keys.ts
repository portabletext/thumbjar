import {spawnSync} from 'node:child_process'
import {createServer} from 'node:http'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {remote} from 'webdriverio'
import {phase} from '../device/util.ts'
import {readKeyMap, walkKeyboard, writeKeyMap, type KeyMap} from '../key-map.ts'
import {safariCapabilities} from './capabilities.ts'
import {dumpEvent, dumpSource} from './dump.ts'
import {
  iosKeyboard,
  iosKeyboardWalk,
  selectIosLayout,
  type IosKeyboardSession,
  type IosKeys,
} from './key-map.ts'

const FIELD = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<textarea id="field" style="width:95vw"></textarea>`

const FIELD_VALUE = "return document.getElementById('field').value"

const CLEAR_FIELD = `const field = document.getElementById('field')
field.select()
document.execCommand('delete')
field.value = ''`

type Browser = Awaited<ReturnType<typeof remote>>

/**
 * The keyboard's native source and taps at screen points, each after `native` switched the session to the native
 * context.
 */
export function nativeKeyboard(
  browser: Browser,
  native: () => Promise<void>,
): IosKeys {
  return {
    async source() {
      await native()
      const xml = (await browser.execute('mobile: source', {
        format: 'xml',
        excludedAttributes: 'visible,accessible,index,traits,enabled',
      })) as string
      // Scratch diagnosis probe for #78, not for merge: off unless THUMBJAR_DUMP is set.
      dumpSource(xml)
      return xml
    },
    async tapAt(x, y) {
      await native()
      dumpEvent('tap', `${x},${y}`)
      await browser.execute('mobile: tap', {x, y})
    },
  }
}

/**
 * The map of the simulator's keyboard for `keyboard`, from the cache in `~/.thumbjar` when it holds one for this
 * simulator runtime, else walked in Mobile Safari on a page of its own and cached. Either way it is written to
 * `out/thumbjar-keys.json`.
 */
export async function iosKeyMap(
  keyboard: string,
  out: string,
): Promise<KeyMap> {
  const runtime = plist(join(simulator(), 'device.plist'), 'runtime', 'raw')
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
    phase('iOS key map loaded from cache')
    return provided({...cached, cacheFile}, out)
  }
  const enabled = enabledKeyboards()
  const server = createServer((_request, response) => {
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
      connectionRetryTimeout: 600_000,
      capabilities: safariCapabilities(),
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
    await browser.url(`http://127.0.0.1:${address.port}/`)
    await browser.$('#field').click()
    await native()
    await browser.$('//XCUIElementTypeKeyboard').waitForExist({timeout: 15_000})
    const session: IosKeyboardSession = {
      ...nativeKeyboard(browser, native),
      async fieldValue() {
        await page()
        const value = (await browser!.execute(FIELD_VALUE)) as string
        dumpEvent('value', JSON.stringify(value))
        return value
      },
      async clearField() {
        await page()
        dumpEvent('clear', '')
        await browser!.execute(CLEAR_FIELD)
      },
    }
    await selectIosLayout(session, layout, enabled)
    const walked = await walkKeyboard(iosKeyboardWalk(session))
    const map = {...walked, keyboard: tag, layout}
    writeKeyMap(cacheFile, map)
    phase(`iOS key map walked ${map.pages.length} pages`)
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

/** The simulator's data directory, from the `THUMBJAR_IOS_UDID` that selects the simulator. */
function simulator(): string {
  const udid = process.env.THUMBJAR_IOS_UDID
  if (!udid) {
    throw new Error(
      'Set THUMBJAR_IOS_UDID to the simulator to type on, see the thumbjar README.',
    )
  }
  return join(
    homedir(),
    'Library',
    'Developer',
    'CoreSimulator',
    'Devices',
    udid,
  )
}

/** The number of keyboards enabled in the simulator, the length of `AppleKeyboards` in its global preferences. */
export function enabledKeyboards(): number {
  const preferences = join(
    simulator(),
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
