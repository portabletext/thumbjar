import {writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {adb} from '../device/adb.ts'
import {purposePageUrl} from '../device/page-url.ts'
import {Device} from '../device/u2.ts'
import {phase, sleep} from '../device/util.ts'
import {androidKeyboardWalk, isRichPanelSwitch} from '../gboard/key-map.ts'
import {closeChrome, openKeyboard} from '../gboard/typing.ts'
import {
  KeyWalkStrandedError,
  readKeyMap,
  walkKeyboard,
  writeKeyMap,
} from '../key-map.ts'
import {composes} from '../keyboard.ts'
import {avdHome, avdName} from '../setup/android.ts'
import {versionName} from './diagnose.ts'
import {readPageModule} from './page-module.ts'

const PACKAGE = 'com.google.android.inputmethod.latin'
// The discovery page connects its own `textarea` with thumbjar's built `thumbjar/page`, which the server
// serves at `/page.js`.
const FIELD = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<textarea id="field" style="width:95vw"></textarea>
<script type="module">
import {connectJar} from './page.js'
const field = document.getElementById('field')
connectJar({field, getText: () => field.value})
</script>`

async function prepareKeys(
  keyboard: string,
  out: string,
  requestedLayout?: string,
): Promise<void> {
  const details = await adb(['shell', 'dumpsys', 'package', PACKAGE])
  const version = versionName(details)
  const avd = await adb(['emu', 'avd', 'name']).then(
    (output) => avdName(output.trim()),
    () => undefined,
  )
  const layout =
    requestedLayout ?? (composes(keyboard) ? 'romaji-qwerty' : 'default')
  const cacheFile =
    version && avd && /^[\w.-]+$/.test(avd)
      ? join(
          avdHome(),
          `${avd}.thumbjar-keys-v1-${encodeURIComponent(version)}-${keyboard}-${encodeURIComponent(layout)}.json`,
        )
      : undefined
  const cached = cacheFile && readKeyMap(cacheFile)

  const pageModule = readPageModule()
  const server = createServer((request, response) => {
    if (request.url === '/page.js') {
      response.writeHead(200, {'content-type': 'text/javascript'})
      response.end(pageModule)
      return
    }
    response.writeHead(200, {'content-type': 'text/html'})
    response.end(FIELD)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('The Gboard discovery page could not get a port.')
  }
  const url = purposePageUrl(
    `http://localhost:${address.port}/`,
    'key-discovery',
  )
  const devices: Device[] = []
  try {
    const device = await openKeyboard(
      'key-discovery',
      {
        url,
        keyboard,
        out,
        ...(requestedLayout === undefined ? {} : {layout: requestedLayout}),
      },
      async () => {
        const device = await Device.connect()
        devices.push(device)
        return device
      },
      {},
      undefined,
      false,
    )
    if (cached && cached.keyboard === keyboard && cached.layout === layout) {
      writeKeyMap(join(out, 'thumbjar-keys.json'), {...cached, cacheFile})
      phase('Gboard key map loaded from cache')
      return
    }
    let walked
    try {
      walked = await walkKeyboard(androidKeyboardWalk(device), {
        defer: isRichPanelSwitch,
        pause: () => sleep(0.15),
      })
    } catch (error) {
      if (error instanceof KeyWalkStrandedError) {
        writeFileSync(
          join(out, 'key-discovery-failure.json'),
          JSON.stringify(error.detail, null, 2),
        )
      }
      throw error
    }
    const map = {...walked, keyboard, layout}
    if (cacheFile) {
      writeKeyMap(cacheFile, map)
    }
    writeKeyMap(join(out, 'thumbjar-keys.json'), {
      ...map,
      ...(cacheFile && {cacheFile}),
    })
    phase(`Gboard key discovery mapped ${map.pages.length} pages`)
  } finally {
    server.close()
    try {
      await closeChrome()
    } finally {
      await Promise.all([
        ...devices.map((device) => device.close()),
        adb(['reverse', '--remove', `tcp:${address.port}`]).catch(() => {}),
      ])
    }
  }
}

const [keyboard, out, requestedLayout] = process.argv.slice(2)
if (!keyboard || !out) {
  throw new Error(
    'Pass a keyboard tag and an output directory to Gboard key discovery.',
  )
}
prepareKeys(keyboard, out, requestedLayout).then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error)
    process.exit(1)
  },
)
