import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {adb} from '../device/adb.ts'
import {purposePageUrl} from '../device/page-url.ts'
import {phase, sleep} from '../device/util.ts'
import {androidKeyboardWalk, isRichPanelSwitch} from '../gboard/key-map.ts'
import {openKeyboard} from '../gboard/typing.ts'
import {
  KeyWalkStrandedError,
  readKeyMap,
  walkKeyboard,
  writeKeyMap,
} from '../key-map.ts'
import {composes} from '../keyboard.ts'
import {avdHome, avdName} from '../setup/android.ts'
import {versionName} from './diagnose.ts'
import {withKeyboardPage} from './keyboard-page.ts'

const PACKAGE = 'com.google.android.inputmethod.latin'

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

  await withKeyboardPage(async (page, connect) => {
    const device = await openKeyboard(
      'key-discovery',
      {
        ...page,
        url: purposePageUrl(page.url, 'key-discovery'),
        keyboard,
        out,
        ...(requestedLayout === undefined ? {} : {layout: requestedLayout}),
      },
      connect,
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
  }, 'throw')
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
