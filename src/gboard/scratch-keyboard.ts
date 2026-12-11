// The Japanese prep's dictionary check on the device: the page Gboard types into and the `ScratchKeyboard`
// `confirmDictionary` drives. It reaches the keyboard through the driver's own helpers, so a check passes
// on every boot the driver can type on: one where an ANR dialog takes focus, Chrome leaves the foreground,
// the layout shows no language key, or Gboard opens a Japanese layout other than romaji QWERTY.

import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {composing} from '../composition.ts'
import {adb} from '../device/adb.ts'
import {purposePageUrl} from '../device/page-url.ts'
import type {Device} from '../device/u2.ts'
import {pyRepr, pySorted, sleep} from '../device/util.ts'
import {parseCapture, type Capture, type ScratchKeyboard} from './dictionary.ts'
import {evalOnField, PAGE_STATE} from './field.ts'
import {packageNodes} from './hierarchy.ts'
import {
  dismissAnr,
  ensureLanguage,
  gboardKeys,
  gboardNodesAfterLanguageBanner,
  isJapanese,
  languageKey,
  openKeyboard,
  roleKey,
} from './typing.ts'

const GBOARD = 'com.google.android.inputmethod.latin'
// The name the check's screen dumps carry in the out directory, `dictionary-keyboard.xml` and the like.
const NAME = 'dictionary'
const ADB_SECONDS = 10

/**
 * Open `pageUrl` in Chrome and raise Gboard on its field, leaving Gboard on the layout it opened on. The URL
 * carries a `thumbjar` search parameter that no device test opens: the check ends by force-stopping Chrome,
 * which keeps the tab, and the driver attaches to the first page whose URL equals the one it opened, so a
 * test that opened the same URL could attach to that stale tab.
 */
export function openScratchKeyboard(
  pageUrl: string,
  connect: () => Promise<Device>,
  out: string,
): Promise<Device> {
  return openKeyboard(
    NAME,
    {
      url: purposePageUrl(pageUrl, 'dictionary-check'),
      out,
    },
    connect,
    {},
  )
}

/**
 * Open `pageUrl` in Chrome, raise Gboard on its field and switch it to Japanese, for the dictionary reload
 * after Gboard was force-stopped. The URL carries its own `thumbjar` search parameter, as the check's does.
 */
export async function raiseJapaneseKeyboard(
  pageUrl: string,
  connect: () => Promise<Device>,
  out: string,
): Promise<Device> {
  const device = await openKeyboard(
    'dictionary-reload',
    {
      url: purposePageUrl(pageUrl, 'dictionary-reload'),
      out,
    },
    connect,
    {},
  )
  try {
    await scratchKeyboard(device, out).switchToJapanese()
    return device
  } catch (error) {
    await device.close()
    throw error
  }
}

const GBOARD_IME = `${GBOARD}/com.android.inputmethod.latin.LatinIME`

/**
 * Enable and select Gboard as the input method, then check Android names it as selected. Android drops a
 * force-stopped input method's selection and may pick another enabled one in its place.
 */
export async function selectGboard(): Promise<void> {
  await adb(['shell', 'ime', 'enable', GBOARD_IME], ADB_SECONDS)
  await adb(['shell', 'ime', 'set', GBOARD_IME], ADB_SECONDS)
  const selected = (
    await adb(
      ['shell', 'settings', 'get', 'secure', 'default_input_method'],
      ADB_SECONDS,
    )
  ).trim()
  if (selected !== GBOARD_IME) {
    throw new Error(
      `Gboard is not the selected keyboard after \`ime set ${GBOARD_IME}\`: Android selects ${pyRepr(selected)}`,
    )
  }
}

/** The `ScratchKeyboard` over `device`, the capture in `out` and the page's `window.__thumbjar`. */
export function scratchKeyboard(device: Device, out: string): ScratchKeyboard {
  const keyboardNodes = () => gboardNodesAfterLanguageBanner(device, NAME, out)
  return {
    isJapanese: async () =>
      isJapanese((await keyboardNodes()).map(({label}) => label)),
    leaveJapanese: async () => {
      await dismissAnr(device)
      const nodes = await keyboardNodes()
      const key = languageKey(nodes)
      if (key === undefined) {
        throw new Error(
          `no language key on the Japanese layout, labels ${pyRepr(pySorted(new Set(nodes.map((node) => node.label))).slice(0, 60))}`,
        )
      }
      await device.click(...key.center)
      for (let check = 0; check < 10; check++) {
        if (!isJapanese((await gboardKeys(device)).keys())) {
          return
        }
        await sleep(0.5)
      }
      throw new Error(
        'Gboard stayed on Japanese after a tap on its language key',
      )
    },
    switchToJapanese: async () => {
      await dismissAnr(device)
      const nodes = await keyboardNodes()
      if (!isJapanese(nodes.map(({label}) => label))) {
        const key = languageKey(nodes)
        if (key !== undefined) {
          await device.click(...key.center)
        } else {
          const space = roleKey(nodes, 'space')?.center
          if (space === undefined) {
            throw new Error(
              'No Gboard language key or Space on the dictionary scratch keyboard.',
            )
          }
          await device.swipe(
            space[0] - 150,
            space[1],
            space[0] + 150,
            space[1],
            0.3,
          )
        }
        let japanese = false
        for (let check = 0; check < 10 && !japanese; check++) {
          japanese = isJapanese((await gboardKeys(device)).keys())
          if (!japanese) {
            await sleep(0.5)
          }
        }
        if (!japanese) {
          throw new Error(
            'Gboard did not switch to Japanese after a tap on its language key or a swipe on Space',
          )
        }
      }
      await ensureLanguage(device, {keyboard: 'ja-JP', name: NAME, out})
    },
    markCapture: async () => {
      const marker = `thumbjar-prep-switch-${randomUUID()}`
      await adb(['shell', 'log', '-t', 'thumbjar', marker], ADB_SECONDS)
      return marker
    },
    capture: () => Promise.resolve(readCapture(out)),
    dump: () => device.dumpHierarchy(),
    typeKyou: async () => {
      for (const letter of 'kyou') {
        const keys = await gboardKeys(device)
        const center = keys.get(letter) ?? keys.get(letter.toUpperCase())
        if (center === undefined) {
          throw new Error(`no Gboard key ${pyRepr(letter)}`)
        }
        await device.click(...center)
        // Paces taps at a typist's speed, as the driver does.
        await sleep(0.4)
      }
    },
    deleteComposition: async () => {
      for (let tap = 0; tap < 8; tap++) {
        const field = await scratchField()
        if (field.text === '' && !composing(field.events)) {
          return
        }
        await gboardKeys(device)
        const key = roleKey(
          packageNodes(await device.dumpHierarchy(), GBOARD),
          'delete',
        )
        if (key === undefined) {
          throw new Error('no Gboard delete key')
        }
        await device.click(...key.center)
        await sleep(0.4)
      }
    },
    field: scratchField,
    sleep,
  }
}

async function scratchField(): Promise<{
  text: string | null
  events: Array<{type: string}>
}> {
  return (await evalOnField(PAGE_STATE)) as {
    text: string | null
    events: Array<{type: string}>
  }
}

function readCapture(out: string): Capture {
  return parseCapture(readFileSync(`${out}/boot-logcat.txt`, 'utf8'))
}
